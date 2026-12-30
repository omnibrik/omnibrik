// Новые версии: раз в сутки по адресу, с которого модуль поставлен, и только если это включено в правилах. Новых прав без согласия человека не получает никто.
import type { FastifyInstance } from 'fastify';
import { phrase, tr } from '@crm/shared/i18n';
import { compareVersions, say } from '@crm/shared/plugin';
import { can } from '@crm/shared/rights';
import { config } from '../../config.ts';
import { loadUser } from '../../core/access.ts';
import { ifFree } from '../../core/bus.ts';
import { AppError, bad } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import type { Sql } from '../../db.ts';
import { downloadModule } from './catalog.ts';
import { install } from './install.ts';
import { adminIds, note } from './runner.ts';
import { readFile } from './schema.ts';
import { authorOf } from './sign.ts';
import { announce, plugins, type Live } from './store.ts';

interface Row { pending: string | null; author_key: string | null; installed_by: string | null }
async function look(app: FastifyInstance, p: Live, row: Row): Promise<void> {
  const sql: Sql = app.sql;
  const raw = await downloadModule(p.source);
  const file = readFile(raw);
  if (file.id !== p.code) throw bad(tr('По адресу модуля лежит другой модуль: {id}', { id: file.id }));
  if (compareVersions(file.version, p.version) <= 0 || row.pending === file.version) return;
  if (row.author_key && authorOf(JSON.parse(raw)) !== row.author_key) throw bad(tr('Новая версия {version} подписана не тем автором, что стоящая. Она не поставлена', { version: file.version }));
  const [name, link] = [say(file.name), `/settings/modules/${p.code}`];
  // Обновляет от имени того, кто поставил: уволенный или потерявший это право уже ничего не решает.
  const user = p.rules.updates === 'auto' && row.installed_by ? await loadUser(sql, row.installed_by) : null;
  if (user && can(user.access, 'modules')) {
    const r = await install(app, user, { raw, source: p.source }, false);
    if (!r.waiting) await notify(sql, await adminIds(sql), phrase('Модуль «{name}» обновлён до версии {version}', { name, version: file.version }), link);
    return;
  }
  await sql.begin(async (tx) => {
    await tx`update plugins set pending = ${JSON.stringify(JSON.parse(raw))}::text::json where id = ${p.id}`;
    await audit(tx, { userId: null, action: 'offer', entity: 'plugin', entityId: p.id, title: name, data: { version: file.version } });
    await notify(tx, await adminIds(tx), phrase('Вышла версия {version} модуля «{name}». Посмотрите, что в ней изменится, и решите, ставить ли её', { name, version: file.version }), link);
    await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
    await announce(tx);
  });
}

export async function checkUpdates(app: FastifyInstance): Promise<void> {
  const sql: Sql = app.sql;
  await ifFree(sql, 'module-updates', async () => {
    for (const p of plugins()) {
      if (p.state !== 'on' || p.rules.updates === 'hand' || !/^https?:/.test(p.source)) continue;
      const [row] = await sql<Row[]>`update plugins set checked_at = now() where id = ${p.id} and (checked_at is null or checked_at < now() - interval '1 day') returning pending ->> 'version' as pending, author_key, installed_by`;
      if (!row) continue;
      try {
        await look(app, p, row);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        // Сервер не ответил или файл негоден: стоящая версия работает, а причина видна в журнале модуля.
        const work = { kind: 'check' as const, title: tr('Поиск новой версии'), handler: { url: p.source }, input: null };
        await note(sql, p, work, { id: crypto.randomUUID(), value: null, error: { text: tr(e.message), own: true, broken: false }, log: [], ms: 0, calls: 1 });
      }
    }
  });
}

const EVERY = 10 * 60_000;
let last = 0;
let going: Promise<void> | null = null;
/** Раз в десять минут смотрит, чья очередь подошла. Загрузка идёт сама по себе и другие дела не держит. */
export function updateTick(app: FastifyInstance): void {
  if (config.sandbox || going || Date.now() - last < EVERY) return;
  last = Date.now();
  going = checkUpdates(app).catch((e) => console.error(tr('Обновления модулей:'), e)).finally(() => (going = null));
}
export const updatesIdle = async (): Promise<void> => void (await going);
