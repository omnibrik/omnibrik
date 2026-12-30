// Подключения и их инструменты в базе. Решение администратора хранится вместе с тем, что он при этом видел.
import { same, type Obj } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { toolFields, type ConnectionView, type ServiceInfo, type ToolInfo, type ToolView } from '@crm/shared/service';
import { bad, missing } from '../../core/errors.ts';
import { byAlphabet } from '../../core/lang.ts';
import { openSecret, sealSecret } from '../../core/security.ts';
import type { Db, Fragment } from '../../db.ts';
import type { Login } from './oauth.ts';

export interface Connection {
  id: string;
  name: string;
  about: string;
  url: string;
  auth: ConnectionView['auth'];
  header: string;
  secret: string | null;
  clientId: string;
  clientSecret: string | null;
  login: Login;
  status: ConnectionView['status'];
}
export interface ToolRow {
  connection_id: string;
  name: string;
  title: string;
  about: string;
  input: Obj;
  output: Obj | null;
  changes: boolean;
  destroys: boolean;
  allowed: boolean;
  agreed: Partial<Agreed> | null;
  seen_at: Date | null;
  gone_at: Date | null;
}
/** Что видел администратор, когда разрешал или отказывал. */
type Agreed = Pick<ToolRow, 'title' | 'about' | 'input' | 'changes' | 'destroys'>;
export type FoundTool = Agreed & Pick<ToolRow, 'name' | 'output'>;

const open = (b: Buffer | null) => (b ? openSecret(b) : null);
export async function loadConnection(db: Db, id: string): Promise<Connection> {
  const [c] = await db`select * from connections where id = ${id} and archived_at is null`;
  if (!c) throw missing('Такого сервиса больше нет среди подключённых');
  return {
    id: c.id, name: c.name, about: c.about, url: c.url, auth: c.auth, header: c.header, secret: open(c.secret), clientId: c.client_id, clientSecret: open(c.client_secret),
    login: JSON.parse(open(c.login) ?? '{}') as Login, status: c.status,
  };
}
export const saveLogin = async (db: Db, id: string, login: Login): Promise<void> => void (await db`update connections set login = ${sealSecret(JSON.stringify(login))} where id = ${id}`);
/** Всё, чего не должно оказаться в ответах, журнале и ошибках. */
export const secretsOf = (c: Connection): string[] =>
  [c.secret, c.clientSecret, c.login.tokens?.access_token, c.login.tokens?.refresh_token, c.login.tokens?.id_token, c.login.client?.client_secret].filter((x): x is string => !!x);

const agreedOf = (t: Agreed): Agreed => ({ title: t.title, about: t.about, input: t.input, changes: t.changes, destroys: t.destroys });
/** Инструмент стал опаснее, чем был, когда его разрешали: до нового решения он не работает. */
const worse = (t: ToolRow) => (t.changes && t.agreed?.changes === false) || (t.destroys && t.agreed?.destroys === false);
export const isAllowed = (t: ToolRow): boolean => t.allowed && !t.gone_at && !worse(t);

/** Чем инструмент отличается от того, на который согласились. */
export function toolNews(t: ToolRow): string[] {
  const { agreed } = t;
  if (!agreed?.input) return [];
  const out: string[] = [];
  if (t.changes !== agreed.changes) out.push(t.changes ? tr('теперь меняет данные') : tr('теперь только читает'));
  if (t.destroys !== agreed.destroys) out.push(t.destroys ? tr('теперь может удалять данные') : tr('больше не удаляет данные'));
  const [before, now] = [toolFields(agreed.input), toolFields(t.input)];
  for (const f of now) {
    const old = before.find((x) => x.path === f.path);
    if (!old) out.push(f.required ? tr('новое обязательное поле «{name}»', { name: f.name }) : tr('новое поле «{name}»', { name: f.name }));
    else if (old.kind !== f.kind || JSON.stringify(old.options) !== JSON.stringify(f.options)) out.push(tr('поле «{name}» принимает другие значения', { name: f.name }));
    else if (f.required && !old.required) out.push(tr('поле «{name}» стало обязательным', { name: f.name }));
  }
  for (const f of before) if (!now.some((x) => x.path === f.path)) out.push(tr('больше нет поля «{name}»', { name: f.name }));
  if (agreed.about !== t.about || agreed.title !== t.title) out.push(tr('другое описание'));
  return out;
}

const toRow = (r: any): ToolRow => ({ ...r, input: JSON.parse(r.input), output: r.output && JSON.parse(r.output) });
const toolsBy = async (db: Db, where: Fragment): Promise<ToolRow[]> => (await db`select t.* from connection_tools t where ${where} order by t.gone_at nulls first, coalesce(nullif(t.title, ''), t.name) ${byAlphabet(db)}`).map(toRow);
const toolsOf = (db: Db, id: string) => toolsBy(db, db`t.connection_id = ${id}` as unknown as Fragment);

const toView = (t: ToolRow, decided: boolean): ToolView => ({
  name: t.name, title: t.title || t.name, about: t.about, changes: t.changes, destroys: t.destroys, allowed: isAllowed(t), fresh: decided && !t.agreed && !t.gone_at, gone: !!t.gone_at, news: toolNews(t),
  fields: toolFields(t.input).map((f) => ({ name: f.name, hint: f.hint, required: f.required })),
});
export async function listConnections(db: Db, archived = false): Promise<ConnectionView[]> {
  const list = await db`select c.* from connections c where c.archived_at is ${archived ? db`not null` : db`null`} order by c.name ${byAlphabet(db)}`;
  const tools = await toolsBy(db, db`true` as unknown as Fragment);
  const used = await db<{ name: string; ids: string[] }[]>`select p.name, array(select distinct m[1] from regexp_matches(p.draft::text || coalesce(v.def::text, ''), '"connectionId": "([0-9a-f-]+)"', 'g') m) as ids
    from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null order by p.name`;
  return list.map((c) => {
    const own = tools.filter((t) => t.connection_id === c.id);
    return {
      id: c.id, name: c.name, about: c.about, url: c.url, auth: c.auth, header: c.header, hasKey: !!c.secret, clientId: c.client_id, status: c.status, error: c.error && tr(c.error), checkedAt: c.checked_at?.toISOString() ?? null,
      tools: own.map((t) => toView(t, own.some((x) => x.agreed))), usedIn: used.filter((p) => p.ids.includes(c.id)).map((p) => p.name),
    };
  });
}

const toInfo = (t: ToolRow): ToolInfo => ({ name: t.name, title: t.title || t.name, about: t.about, input: t.input, output: t.output, changes: t.changes, ...(t.seen_at ? {} : { unseen: true }) });
/** Разрешённое: только это видят конструктор и проверка процесса. */
export async function listServices(db: Db): Promise<ServiceInfo[]> {
  const list = await db<{ id: string; name: string }[]>`select id, name from connections where archived_at is null order by name ${byAlphabet(db)}`;
  const tools = await toolsBy(db, db`t.allowed and t.gone_at is null` as unknown as Fragment);
  return list.map((c) => ({ id: c.id, name: c.name, tools: tools.filter((t) => t.connection_id === c.id && isAllowed(t)).map(toInfo) }));
}
/** Инструмент перед самым вызовом: разрешение могли отобрать, пока заявка стояла в очереди. */
export async function needTool(db: Db, connectionId: string | null, name: string): Promise<{ connection: Connection; tool: ToolInfo }> {
  if (!connectionId) throw bad('Не выбран сервис');
  const connection = await loadConnection(db, connectionId);
  const [t] = await toolsBy(db, db`t.connection_id = ${connectionId} and t.name = ${name}` as unknown as Fragment);
  if (!t || !isAllowed(t)) throw bad(tr('Инструмент «{name}» сервиса «{service}» не разрешён. Его включает администратор в «Настройках», «Сервисы»', { name, service: connection.name }));
  return { connection, tool: toInfo(t) };
}

/** Записывает то, что прислал сервис. Возвращает названия появившихся, пропавших и изменившихся инструментов: сами они ничего не включают. */
export async function saveTools(db: Db, id: string, found: FoundTool[]): Promise<string[]> {
  const before = await toolsOf(db, id);
  const known = before.some((t) => t.seen_at);
  const news: string[] = [];
  for (const f of found) {
    const old = before.find((t) => t.name === f.name);
    // Разрешение из документа настройки действует, пока инструмент не опаснее, чем там сказано.
    const agreed = old && !old.seen_at && old.agreed && !(f.changes && !old.agreed.changes) && !(f.destroys && !old.agreed.destroys) ? agreedOf(f) : (old?.agreed ?? null);
    if (!old?.seen_at || old.gone_at || !same(agreedOf(old), agreedOf(f))) news.push(f.title || f.name);
    await db`insert into connection_tools ${db({ connection_id: id, name: f.name, title: f.title, about: f.about, input: JSON.stringify(f.input), output: f.output && JSON.stringify(f.output), changes: f.changes, destroys: f.destroys, agreed: agreed && db.json(agreed as never), seen_at: new Date() })}
      on conflict (connection_id, name) do update set title = excluded.title, about = excluded.about, input = excluded.input, output = excluded.output, changes = excluded.changes, destroys = excluded.destroys,
        agreed = excluded.agreed, seen_at = excluded.seen_at, gone_at = null`;
  }
  for (const t of before) {
    if (found.some((f) => f.name === t.name) || t.gone_at) continue;
    news.push(t.title || t.name);
    // Инструмент, который никому не разрешали, помнить незачем.
    if (t.allowed) await db`update connection_tools set gone_at = now() where connection_id = ${id} and name = ${t.name}`;
    else await db`delete from connection_tools where connection_id = ${id} and name = ${t.name}`;
  }
  return known ? news : [];
}
/** Решение администратора: список разрешённых. Про остальные он тоже решил, поэтому новыми они больше не считаются. */
export async function decideTools(db: Db, id: string, allowed: string[]): Promise<void> {
  const list = await toolsOf(db, id);
  const unknown = allowed.find((name) => !list.some((t) => t.name === name && !t.gone_at));
  if (unknown) throw bad(tr('Инструмента «{name}» у сервиса больше нет', { name: unknown }));
  for (const t of list) {
    if (t.gone_at) await db`delete from connection_tools where connection_id = ${id} and name = ${t.name}`;
    else await db`update connection_tools set allowed = ${allowed.includes(t.name)}, agreed = ${db.json(agreedOf(t) as never)} where connection_id = ${id} and name = ${t.name}`;
  }
}

/** Можно ли передать наружу личное поле: разрешения дают на процесс, получателя и значение. */
export async function loadPermits(db: Db, processId: string | undefined): Promise<(target: string, ref: string) => boolean> {
  const list = processId ? await db<{ target: string; ref: string }[]>`select target, ref from give_permits where process_id = ${processId}` : [];
  return (target, ref) => list.some((p) => p.target === target && p.ref === ref);
}

export interface DocTool {
  name: string;
  changes: boolean;
  destroys: boolean;
}
/** Что разрешено, для документа настройки. */
export const allowedTools = async (db: Db, id: string): Promise<DocTool[]> =>
  (await toolsOf(db, id)).filter(isAllowed).map(({ name, changes, destroys }) => ({ name, changes, destroys })).sort((a, b) => (a.name < b.name ? -1 : 1));
/** Разрешения из документа. Инструмента, который сервис ещё не показывал, может и не быть: он заработает после проверки, если не окажется опаснее. */
export async function allowFromDoc(db: Db, id: string, list: DocTool[]): Promise<void> {
  const known = await toolsOf(db, id);
  for (const t of known) {
    const wish = list.find((x) => x.name === t.name);
    if (!t.seen_at && !wish) await db`delete from connection_tools where connection_id = ${id} and name = ${t.name}`;
    else if (t.seen_at) await db`update connection_tools set allowed = ${!!wish && !(t.changes && !wish.changes) && !(t.destroys && !wish.destroys)}, agreed = ${db.json(agreedOf(t) as never)} where connection_id = ${id} and name = ${t.name}`;
  }
  for (const t of list) {
    if (known.some((x) => x.name === t.name && x.seen_at)) continue;
    await db`insert into connection_tools ${db({ connection_id: id, name: t.name, changes: t.changes, destroys: t.destroys, allowed: true, agreed: db.json({ changes: t.changes, destroys: t.destroys }) })}
      on conflict (connection_id, name) do update set changes = excluded.changes, destroys = excluded.destroys, allowed = true, agreed = excluded.agreed`;
  }
}
