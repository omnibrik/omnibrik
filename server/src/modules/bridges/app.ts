// Ключи приложения: компания один раз получает их у самого сервиса (Телеграм, my.telegram.org), и без них мост этой сети не запускается.
// В базе они запечатаны ключом шифрования CRM, службе уходят файлом в закрытой папке: мост пользуется ими сам. Наружу видно только номер, кто его вписал и когда.
import { mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { phrase, tr } from '@crm/shared/i18n';
import { appFile, BRIDGES, readBridgeApp, type BridgeApp, type BridgeNet, type BridgeView } from '@crm/shared/upgrade/bridges';
import { config } from '../../config.ts';
import { bad } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { openSecret, readable, sealSecret } from '../../core/security.ts';
import { putFile } from '../../core/swap.ts';
import type { Db } from '../../db.ts';
import { managed } from '../system/service.ts';

interface Kept {
  id: number;
  sealed: string;
  /** id сотрудника. */
  by: string;
  at: string;
}
const KEY = 'bridge_app';
/** null: не вписаны, или на сервере уже другой файл secret.key и прочитать их нечем: тогда их вписывают заново. */
async function load(db: Db, net: BridgeNet): Promise<(Kept & { app: BridgeApp }) | null> {
  const [s] = await db<{ value: Kept | null }[]>`select value -> ${net}::text as value from settings where key = ${KEY}`;
  const sealed = s?.value && Buffer.from(s.value.sealed, 'base64');
  const app = sealed && readable(sealed) ? readBridgeApp({ net, id: s.value!.id, hash: openSecret(sealed) }) : null;
  return app && { ...s.value!, app };
}
export const hasApp = async (db: Db, net: BridgeNet): Promise<boolean> => !!(await load(db, net));
export async function appView(db: Db, net: BridgeNet): Promise<NonNullable<BridgeView['app']> | null> {
  const k = await load(db, net);
  if (!k) return null;
  const [u] = await db<{ name: string }[]>`select name from users where id = ${k.by}`;
  return { id: k.id, by: u?.name ?? null, at: k.at };
}

/**
 * Номера программ, чьи ключи опубликованы: официальные приложения Телеграма и примеры из его открытых программ и библиотек. Телеграм узнаёт в них чужую программу, и вход с ними либо не пройдёт, либо кончится блокировкой.
 * Только номера: сами ключи в проекте не лежат.
 */
const PUBLIC = [4, 5, 6, 8, 9, 2040, 2496, 2834, 2899, 10840, 12345, 17349, 21724, 94575, 611335, 1025907];
const wrong = (field: 'id' | 'hash', text: string) => bad(text, { [field]: text });
/** Что вписал человек. Перепутанные поля и чужие ключи узнаём сразу: сам мост об этом промолчал бы до входа. */
export function readApp(net: BridgeNet, given: { id: string | number; hash: string }): BridgeApp {
  const [id, hash] = [String(given.id).trim(), given.hash.trim().toLowerCase()];
  if (/^\d{1,10}$/.test(hash) && /^[0-9a-f]{32}$/i.test(id)) throw bad('Похоже, значения перепутаны местами: число это App api_id.');
  const app = readBridgeApp({ net, id: /^\d{1,10}$/.test(id) ? Number(id) : 0, hash });
  if (app && (PUBLIC.includes(app.id) || /^(.)\1*$/.test(hash))) throw wrong('id', tr('Это ключи чужой программы или пример, их знают все. За такие Телеграм закрывает вход. Получите свои на my.telegram.org'));
  if (app) return app;
  if (!readBridgeApp({ net, id: 1, hash })) throw wrong('hash', /^[0-9a-f]+$/.test(hash) ? tr('В App api_hash ровно 32 знака, а здесь {n}. Скопируйте его целиком', { n: hash.length }) : tr('App api_hash это 32 знака: цифры и латинские буквы от a до f. Скопируйте его целиком'));
  throw wrong('id', tr('App api_id это число, обычно из 7 или 8 цифр. Скопируйте его целиком'));
}
export async function saveApp(tx: Db, app: BridgeApp, by: string): Promise<void> {
  const kept: Kept = { id: app.id, sealed: sealSecret(app.hash).toString('base64'), by, at: new Date().toISOString() };
  await tx`insert into settings (key, value) values (${KEY}, ${tx.json({ [app.net]: kept } as never)}) on conflict (key) do update set value = settings.value || excluded.value`;
  await audit(tx, { userId: by, action: 'change', entity: 'settings', title: phrase('Ключи приложения вписаны: {name}', { name: phrase(BRIDGES[app.net].name) }), data: { net: app.net } });
}
export async function dropApp(tx: Db, net: BridgeNet, by: string): Promise<void> {
  const gone = await tx`update settings set value = value - ${net}::text where key = ${KEY} and value ? ${net}::text`;
  if (gone.count) await audit(tx, { userId: by, action: 'change', entity: 'settings', title: phrase('Ключи приложения убраны: {name}', { name: phrase(BRIDGES[net].name) }), data: { net } });
}

/** Перекладывает ключи из базы в файл для службы: когда их вписали, перед каждой просьбой и при старте CRM. После восстановления из копии файла нет, а в базе они есть. */
export async function layApp(db: Db, net: BridgeNet): Promise<void> {
  // У пробной копии службы нет, и свой файл она не пишет.
  if (!managed()) return;
  const dir = resolve(config.dataDir, 'bridges');
  const at = resolve(dir, appFile(net));
  const [{ kept }] = await db<{ kept: boolean }[]>`select exists (select 1 from settings where key = ${KEY} and value ? ${net}::text) as kept`;
  if (!kept) return rm(at, { force: true });
  const k = await load(db, net);
  // Прочитать нечем: прежний файл, если он цел, лучше, чем никакого.
  if (!k) return;
  const text = JSON.stringify(k.app);
  if ((await readFile(at, 'utf8').catch(() => '')) === text) return;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await putFile(at, text, 0o600);
}
