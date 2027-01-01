// Самопроверка установки: то, что ломается молча и замечают слишком поздно. Главное: адрес клиента за прокси, путь /mcp, закрытый порт.
import { createHash, randomBytes } from 'node:crypto';
import { lchown, readFile, rm, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import type { Release } from '../../server/src/modules/system/release.ts';
import { needSign } from '../../server/src/modules/system/release.ts';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { checkBridges } from './bridge-linux.ts';
import { BACKUPS, envOf, RELEASES, userOf, VAR, type Site } from './files.ts';
import { put, State } from './hands.ts';
import { handsOf, idsOf, isActive, quiet, versionOf } from './linux.ts';

export interface Finding {
  ok: boolean;
  text: string;
  /** Как исправить. */
  fix?: string;
}
const seen = (ok: boolean, yes: string, no: string, fix?: string): Finding => (ok ? { ok, text: yes } : { ok, text: no, ...(fix ? { fix } : {}) });

/** Что ответила CRM на вопрос «от кого пришёл запрос». Проверочный адрес и подделанный заголовок отличаются от местного. */
export function judgeAddress(seenIp: string | null, forged: string): Finding {
  if (seenIp === null) return { ok: false, text: tr('CRM не ответила на проверку адреса клиента') };
  if (seenIp === forged) return { ok: false, text: tr('CRM верит любому адресу, который назвал сам клиент: ограничения входа по сети не работают'), fix: tr('Перед CRM должен стоять только один прокси, а CRM_TRUST_PROXY должен быть равен 1') };
  return { ok: true, text: tr('Адрес клиента определяется верно: {ip}', { ip: seenIp }) };
}
/** Почему Caddy не принял адрес: systemctl причины не называет, её пишет в журнал сам Caddy. */
export function caddyWhy(log: string): string {
  const text = [...log.matchAll(/"error":\s*"((?:[^"\\]|\\.)+)"/g)].at(-1)?.[1].replaceAll('\\"', '"') ?? '';
  const port = /:(\d+): bind: address already in use/.exec(text)?.[1];
  if (port) return tr('Порт {port} занят другой программой, а через него открывают CRM. Какой, покажет команда: sudo ss -ltnp. Остановите её и повторите', { port });
  return tr('Caddy не принял настройки адреса: {why}', { why: text || 'journalctl -u caddy' });
}
const reach = (host: string, port: number) => new Promise<boolean>((done) => {
  const s = connect({ host, port, timeout: 2000 });
  const end = (x: boolean) => {
    s.destroy();
    done(x);
  };
  s.on('connect', () => end(true)).on('error', () => end(false)).on('timeout', () => end(false));
});

/** Не меняли ли программу после установки: каждый файл сверяется с подписанным списком. */
export async function checkProgram(version: string): Promise<Finding> {
  const dir = `${RELEASES}/${version}`;
  try {
    const text = await readFile(`${dir}/release.json`);
    needSign(text, await readFile(`${dir}/release.sig`, 'utf8'), RELEASE_KEYS);
    const { files } = JSON.parse(text.toString('utf8')) as Release;
    for (const [path, [size, sum]] of Object.entries(files)) {
      const at = resolve(dir, path);
      if ((await stat(at)).size !== size || createHash('sha256').update(await readFile(at)).digest('hex') !== sum) return { ok: false, text: tr('Файл программы изменён: {path}', { path }), fix: tr('Поставьте эту версию заново из файла выпуска') };
    }
    return { ok: true, text: tr('Программа {version} совпадает с подписанным выпуском', { version }) };
  } catch (e) {
    return { ok: false, text: tr('Программу {version} не проверить: {why}', { version, why: (e as Error).message }), fix: tr('Поставьте эту версию заново из файла выпуска') };
  }
}

export async function checkSite(s: Site): Promise<Finding[]> {
  const out: Finding[] = [];
  const logs = tr('Журнал: crm logs {name}', { name: s.name });
  out.push(seen(await isActive(s.name), tr('CRM работает'), tr('CRM не запущена'), tr('Запустите: crm start {name}. {logs}', { name: s.name, logs })));
  const local = await fetch(`http://127.0.0.1:${s.port}/api/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  out.push(seen(local, tr('CRM отвечает, база доступна'), tr('CRM не отвечает'), logs));
  out.push(await checkProgram(await versionOf(s.name)));

  // Снаружи порт CRM закрыт: иначе прокси обходят и называют любой адрес.
  const outer = Object.values(networkInterfaces()).flat().filter((x) => x && !x.internal).map((x) => x!.address);
  const open = (await Promise.all(outer.map((ip) => reach(ip, s.port)))).some(Boolean);
  out.push(seen(!open && envOf(s).CRM_HOST === '127.0.0.1', tr('Порт CRM снаружи закрыт'), tr('Порт {port} открыт мимо прокси', { port: s.port }), tr('CRM_HOST должен быть 127.0.0.1')));

  // Как её видят люди: через домен, сертификат и прокси.
  const site = async (path: string, init: RequestInit = {}) => fetch(`${s.url}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(10_000), ...init });
  const health = await site('/api/health').then((r) => r.status, (e: { cause?: { message?: string } }) => String(e.cause?.message ?? e));
  out.push(seen(health === 200, tr('Адрес {url} открывается, сертификат в порядке', { url: s.url }), tr('Адрес {url} не открывается: {why}', { url: s.url, why: String(health) }), tr('Проверьте, что домен указывает на этот сервер, а порты 80 и 443 открыты. Журнал: journalctl -u caddy')));
  if (health === 200) {
    const well = await site('/.well-known/oauth-protected-resource').then((r) => r.headers.get('content-type')?.includes('json') ?? false, () => false);
    // Без ключа /mcp отвечает 401, а страница сайта вместо него значила бы, что прокси отдаёт путь не туда.
    const mcp = await site('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status, () => 0);
    out.push(seen(well && mcp === 401, tr('Прокси пропускает ИИ-агентов'), tr('Прокси не пропускает /mcp или /.well-known'), tr('К CRM должны идти все пути, а не только /api')));
    const token = randomBytes(24).toString('hex');
    const file = `${VAR}/${s.name}/state/probe`;
    const forged = '203.0.113.77';
    const { gid } = await idsOf(userOf(s.name));
    try {
      await put(file, token, 0o640, (temp) => lchown(temp, 0, gid));
      const ip = await site('/api/system/probe', { headers: { 'x-crm-probe': token, 'x-forwarded-for': forged } }).then(async (r) => (r.ok ? ((await r.json()) as { ip: string }).ip : null), () => null);
      out.push(judgeAddress(ip, forged));
    } finally {
      await rm(file, { force: true });
    }
  }

  const h = await handsOf(s);
  const state = await new State(h).load();
  out.push(seen(Date.now() - Date.parse(state.seenAt) < 3_600_000, tr('Служба обновлений и копий просыпается'), tr('Служба обновлений и копий давно не просыпалась'), tr('Проверьте: systemctl status crm-tend@{name}.timer', { name: s.name })));
  const [last] = await new State(h).backups();
  out.push(seen(!last || last.tried?.ok !== false, last ? tr('Последняя копия: {id}', { id: last.id }) : tr('Копий ещё не было, первая сделается ночью'), tr('Последняя копия не прошла проверку'), tr('Сделайте новую: crm backup {name}', { name: s.name })));
  if (last?.away && !last.away.ok) out.push({ ok: false, text: tr('Копии не уходят на другой диск или сервер') , fix: tr('Причина: journalctl -u crm-tend@{name}', { name: s.name }) });
  const mode = (await stat(`${BACKUPS}/${s.name}`)).mode & 0o777;
  out.push(seen(mode === 0o700, tr('Папка копий закрыта от остальных'), tr('Папку копий может прочитать кто-то ещё'), `chmod 700 ${BACKUPS}/${s.name}`));
  out.push(seen((await quiet('/usr/bin/systemctl', ['is-enabled', `crm@${s.name}.service`])) === 'enabled', tr('CRM запустится сама после перезагрузки сервера'), tr('После перезагрузки сервера CRM сама не запустится'), `systemctl enable crm@${s.name}`));
  return [...out, ...(await checkBridges(s))];
}
