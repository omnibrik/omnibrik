// Подключённые сервисы и ИИ. Файлы миграций: 73x.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { aiRefs, guarded, type AiAsk, type AiState, type AiUsage, type AiView } from '@crm/shared/ai';
import type { Json } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import type { ProcessDef, Ref } from '@crm/shared/process';
import { stepRefs } from '@crm/shared/publish';
import { can, isAdmin, processGrant } from '@crm/shared/rights';
import type { ConnectionView, ServiceInfo } from '@crm/shared/service';
import { allSteps } from '@crm/shared/tree';
import { processValues, valueMap } from '@crm/shared/values';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { config } from '../../config.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { needOutside } from '../../core/outside.ts';
import { audit, emit, everySecond, notify } from '../../core/events.ts';
import { readable, sealSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { redact } from '../config/def-map.ts';
import { readAiStep, readToolStep } from '../processes/schema.ts';
import { loadWorld } from '../processes/world.ts';
import { aiState, checkAi, costOf, isReady, loadAi, monthOf, needOn, spentSince, type AiConfig } from './ai.ts';
import { aiQueue, tryAi } from './ai-step.ts';
import { askTools } from './mcp.ts';
import { needUrl } from './net.ts';
import { backUrl, cardUrl, clientCard, finishLogin, startLogin } from './oauth.ts';
import { decideTools, listConnections, listServices, loadConnection, saveTools } from './store.ts';
import { toolQueue, tryTool } from './tool-step.ts';
import './config-part.ts';
import './operations.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const text = (max: number) => z.string().trim().max(max, 'Слишком длинный текст');

const header = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9-]{0,60}$/, 'Имя заголовка: латинские буквы, цифры и дефис');
const body = z.object({
  name: text(80).min(1, 'Напишите название'), about: text(500).default(''), url: text(2000).min(1, 'Вставьте адрес'), auth: z.enum(['none', 'key', 'oauth']), header: header.default('Authorization'),
  /** Нет значения: оставить прежний. */
  key: z.string().trim().max(10_000, 'Слишком длинный ключ').regex(/^[\t\x20-\x7e]*$/, 'В ключе недопустимые знаки').optional(),
  clientId: text(500).default(''), clientSecret: z.string().trim().max(5000).optional(),
});
/** Правка части полей: значения по умолчанию здесь стёрли бы то, о чём не просили. */
const patch = body.extend({ about: text(500), header, clientId: text(500) }).partial();
type Body = z.infer<typeof body>;
const OWN_HEADERS = ['host', 'connection', 'content-length', 'content-type', 'accept', 'transfer-encoding', 'accept-encoding', 'mcp-session-id', 'mcp-protocol-version'];

const updated = async (tx: Db) => {
  await emit(tx, 'push', { userIds: 'all', topic: 'connections' });
  await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
};
const adminsOf = async (db: Db): Promise<string[]> =>
  (await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person'`).map((u) => u.id);

/** Спрашивает у сервиса инструменты и записывает, что получилось. Ошибка сервиса это состояние подключения, а не ошибка запроса. */
async function check(sql: Sql, id: string): Promise<{ news: string[]; name: string; login: boolean }> {
  const c = await loadConnection(sql, id);
  try {
    const found = await askTools(sql, c);
    const news = await sql.begin(async (tx) => {
      const [live] = await tx`select url from connections where id = ${id} and archived_at is null for update`;
      // Пока сервис отвечал, адрес поменяли: это инструменты другого сервиса.
      if (live?.url !== c.url) return [];
      const news = await saveTools(tx, id, found);
      await tx`update connections set status = 'ok', error = null, checked_at = now() where id = ${id}`;
      await updated(tx);
      return news;
    });
    return { news, name: c.name, login: false };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    const login = e.code === 'login';
    await sql.begin(async (tx) => {
      await tx`update connections set status = ${login ? 'login' : 'error'}, error = ${e.message}, checked_at = now() where id = ${id} and url = ${c.url}`;
      await updated(tx);
    });
    return { news: [], name: c.name, login: login && c.status === 'ok' };
  }
}

let checking: Promise<void> | null = null;
let checked = 0;
/** Раз в сутки сверяет инструменты каждого сервиса: администратор узнаёт о переменах раньше, чем о них споткнётся заявка. */
async function connectionTick(sql: Sql): Promise<void> {
  if (checking || config.sandbox || Date.now() - checked < 60_000) return;
  checked = Date.now();
  const [c] = await sql<{ id: string }[]>`select id from connections where archived_at is null and status in ('ok', 'error') and checked_at < now() - interval '1 day' order by checked_at limit 1`;
  if (!c) return;
  checking = (async () => {
    const { news, name, login } = await check(sql, c.id);
    if (news.length) await notify(sql, await adminsOf(sql), phrase('Сервис «{name}» поменял инструменты: {list}. Новые сами не включаются, посмотрите и решите', { name, list: news.slice(0, 5).join(', ') + (news.length > 5 ? '…' : '') }), '/settings/connections');
    if (login) await notify(sql, await adminsOf(sql), phrase('В сервис «{name}» нужно войти заново: процессы с ним останавливаются', { name }), '/settings/connections', 'error');
  })().catch((e) => console.error(tr('Проверка сервиса:'), e)).finally(() => (checking = null));
}

/** Процессы, которые хотят передать наружу личные данные: чего именно и куда. */
export async function listAsks(db: Db, u: SessionUser): Promise<AiAsk[]> {
  const list = await db<{ id: string; name: string; draft: ProcessDef; live: ProcessDef | null }[]>`select p.id, p.name, p.draft, v.def as live from processes p left join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and (p.draft::text ~ '"kind": "(ai|tool)"' or v.def::text ~ '"kind": "(ai|tool)"') order by p.name ${byAlphabet(db)}`;
  if (!list.length) return [];
  const world = await loadWorld(db, u.access);
  const names = new Map((await listServices(db)).map((s) => [s.id, s.name]));
  const permits = await db<{ process_id: string; target: string; ref: string }[]>`select process_id, target, ref from give_permits`;
  const out: AiAsk[] = [];
  for (const p of list) {
    const asks = new Map<string, AiAsk>();
    for (const def of [p.draft, ...(p.live ? [p.live] : [])]) {
      const values = valueMap(processValues(def, world));
      const closed = guarded(def, (ref) => values.get(ref));
      for (const s of allSteps(def.steps)) {
        const target = s.kind === 'ai' ? 'ai' : s.kind === 'tool' ? s.connectionId : null;
        if (!target || (s.kind !== 'ai' && s.kind !== 'tool') || (target !== 'ai' && !names.has(target))) continue;
        for (const ref of s.kind === 'ai' ? aiRefs(s) : stepRefs(s, values)) {
          if (closed(ref) !== 'personal') continue;
          const ask = asks.get(target) ?? { processId: p.id, name: p.name, target, to: target === 'ai' ? tr('ИИ') : names.get(target)!, fields: [] };
          asks.set(target, ask);
          if (!ask.fields.some((f) => f.ref === ref)) ask.fields.push({ ref, name: values.get(ref)?.name ?? ref, allowed: permits.some((x) => x.process_id === p.id && x.target === target && x.ref === ref) });
        }
      }
    }
    out.push(...asks.values());
  }
  return out;
}

/** Личное наружу разрешает администратор, и разрешал он для прежнего адреса. Сам администратор меняет адрес уже зная об этом. */
async function forgetPermits(tx: Db, u: SessionUser, target: string): Promise<void> {
  if (!isAdmin(u.access)) await tx`delete from give_permits where target = ${target}`;
}

export default async function connections(app: FastifyInstance) {
  const { sql } = app;
  everySecond(connectionTick);
  everySecond(async function toolTick(sql) {
    await toolQueue.tick(sql);
  });
  everySecond(async function aiTick(sql) {
    await aiQueue.tick(sql);
  });
  app.addHook('onClose', async () => {
    await Promise.all([toolQueue.idle(), aiQueue.idle(), checking]);
  });

  const view = async (id: string): Promise<ConnectionView> => {
    const found = (await listConnections(sql)).find((c) => c.id === id);
    if (!found) throw missing('Такого сервиса больше нет среди подключённых');
    return found;
  };
  /** Проверяет настройки до записи: ошибка в адресе видна сразу. */
  const checkBody = (b: Pick<Body, 'url' | 'header' | 'auth'>) => {
    const url = needUrl(b.url);
    if (OWN_HEADERS.includes(b.header.toLowerCase())) throw bad('Этот заголовок занят самим запросом', { header: 'Выберите другой' });
    return url;
  };

  // ——— Подключения ———

  app.get('/connections', async (req): Promise<{ list: ConnectionView[]; back: string; inner: string[] }> => {
    need(req, 'settings');
    const q = read(z.object({ archived: z.string().optional() }), req.query);
    return { list: await listConnections(sql, !!q.archived), back: backUrl(), inner: config.innerHosts };
  });
  app.post('/connections', async (req) => {
    const u = need(req, 'settings');
    const b = read(body, req.body);
    checkBody(b);
    return sql.begin(async (tx) => {
      const [c] = await tx<{ id: string }[]>`insert into connections (name, about, url, auth, header, secret, client_id, client_secret, status, created_by)
        values (${b.name}, ${b.about}, ${b.url}, ${b.auth}, ${b.header}, ${b.auth === 'key' && b.key ? sealSecret(b.key) : null}, ${b.clientId}, ${b.auth === 'oauth' && b.clientSecret ? sealSecret(b.clientSecret) : null}, ${b.auth === 'oauth' ? 'login' : 'new'}, ${u.id}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'connection', entityId: c.id, title: b.name });
      await updated(tx);
      return { id: c.id };
    });
  });
  app.patch('/connections/:id', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const b = read(patch, req.body);
    await sql.begin(async (tx) => {
      const [old] = await tx`select * from connections where id = ${id} and archived_at is null for update`;
      if (!old) throw missing('Такого сервиса больше нет среди подключённых');
      const next = { name: b.name ?? old.name, about: b.about ?? old.about, url: b.url ?? old.url, auth: b.auth ?? old.auth, header: b.header ?? old.header, clientId: b.clientId ?? old.client_id };
      const url = checkBody(next);
      const moved = url.origin !== new URL(old.url).origin;
      // Иначе прежний ключ ушёл бы на новый адрес, а его мог вписать не тот, кому ключ доверили.
      if (moved && old.secret && next.auth === 'key' && !b.key) throw bad('Адрес ведёт в другой сервис. Вместе с ним впишите ключ', { key: 'Впишите ключ' });
      const secret = next.auth !== 'key' ? null : b.key === undefined ? old.secret : b.key ? sealSecret(b.key) : null;
      const clientSecret = next.auth !== 'oauth' || (moved && b.clientSecret === undefined) ? null : b.clientSecret === undefined ? old.client_secret : b.clientSecret ? sealSecret(b.clientSecret) : null;
      const again = next.url !== old.url || next.auth !== old.auth || next.clientId !== old.client_id || b.clientSecret !== undefined;
      const login = next.auth === 'oauth' && !again ? old.login : null;
      const status = next.auth === 'oauth' && !login ? 'login' : again || b.key !== undefined || next.header !== old.header ? 'new' : old.status;
      await tx`update connections set name = ${next.name}, about = ${next.about}, url = ${next.url}, auth = ${next.auth}, header = ${next.header}, client_id = ${next.clientId}, secret = ${secret}, client_secret = ${clientSecret}, login = ${login},
        status = ${status}, error = ${status === old.status ? old.error : null} where id = ${id}`;
      // Другой сервис: прежние разрешения были не про его инструменты.
      if (moved) await tx`delete from connection_tools where connection_id = ${id}`;
      if (moved) await forgetPermits(tx, u, id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'connection', entityId: id, title: next.name, data: { url: redact(next.url), auth: next.auth, ...(b.key !== undefined ? { newKey: true } : {}) } });
      await updated(tx);
    });
    return { ok: true };
  });
  app.delete('/connections/:id', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      // Ключи отключённого сервиса не хранятся: после возврата их впишут снова.
      const [c] = await tx<{ name: string }[]>`update connections set archived_at = now(), secret = null, client_secret = null, login = null, status = 'new', error = null where id = ${id} and archived_at is null returning name`;
      if (!c) throw missing('Такого сервиса больше нет среди подключённых');
      await audit(tx, { userId: u.id, action: 'archive', entity: 'connection', entityId: id, title: c.name });
      await updated(tx);
      return { ok: true };
    });
  });
  app.post('/connections/:id/restore', async (req) => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [c] = await tx<{ name: string }[]>`update connections set archived_at = null, status = case when auth = 'oauth' then 'login' else 'new' end where id = ${id} and archived_at is not null returning name`;
      if (!c) throw missing('Такого сервиса в архиве нет');
      await audit(tx, { userId: u.id, action: 'restore', entity: 'connection', entityId: id, title: c.name });
      await updated(tx);
      return { ok: true };
    });
  });
  app.post('/connections/:id/check', async (req): Promise<ConnectionView> => {
    need(req, 'settings');
    const { id } = read(one, req.params);
    await check(sql, id);
    return view(id);
  });
  app.put('/connections/:id/tools', async (req): Promise<ConnectionView> => {
    const u = need(req, 'settings');
    const { id } = read(one, req.params);
    const { allowed } = read(z.object({ allowed: z.array(z.string().max(200)).max(1000) }), req.body);
    await sql.begin(async (tx) => {
      const [c] = await tx<{ name: string }[]>`select name from connections where id = ${id} and archived_at is null for update`;
      if (!c) throw missing('Такого сервиса больше нет среди подключённых');
      await decideTools(tx, id, allowed);
      await audit(tx, { userId: u.id, action: 'change', entity: 'connection', entityId: id, title: c.name, data: { tools: allowed } });
      await updated(tx);
    });
    return view(id);
  });

  // ——— Вход через сервис ———

  app.post('/connections/:id/login', async (req) => {
    const u = need(req, 'settings');
    return { url: await startLogin(sql, read(one, req.params).id, u.id) };
  });
  app.post('/connections/back', async (req): Promise<ConnectionView> => {
    const u = need(req, 'settings');
    const b = read(z.object({ state: z.string().min(1, 'Сервис вернул не всё, что нужно').max(500), code: z.string().max(5000).optional(), iss: z.string().max(2000).optional(), error: z.string().max(500).optional() }), req.body);
    const c = await finishLogin(sql, u.id, b);
    await audit(sql, { userId: u.id, action: 'login', entity: 'connection', entityId: c.id, title: c.name });
    await check(sql, c.id);
    return view(c.id);
  });
  /** Визитная карточка CRM: её читает чужой сервис, когда человек в него входит. Кроме названия и адреса возврата, в ней ничего нет. */
  app.get('/connections/client.json', { config: { public: true } }, async () => {
    const id = cardUrl();
    if (!id) throw missing('Такого адреса нет');
    return { client_id: id, ...clientCard() };
  });

  // ——— Конструктор ———

  const builds = async (u: SessionUser) => {
    if (can(u.access, 'processes') || can(u.access, 'settings')) return;
    const list = await sql<{ id: string; kind_id: string }[]>`select id, kind_id from processes where archived_at is null`;
    if (!list.some((p) => processGrant(u.access, p.id, p.kind_id).edit)) throw forbidden();
  };
  app.get('/connections/tools', async (req): Promise<ServiceInfo[]> => {
    await builds(me(req));
    return listServices(sql);
  });
  const samples = z.record(z.string().max(200), z.json());
  app.post('/connections/try', async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ step: z.unknown(), values: samples }), req.body);
    const step = readToolStep(b.step);
    await audit(sql, { userId: u.id, action: 'try', entity: 'connection', entityId: step.connectionId, title: step.tool });
    return tryTool(sql, step, b.values as Record<string, Json>);
  });

  // ——— ИИ ———

  app.get('/ai', async (req): Promise<AiView> => {
    need(req, 'settings');
    const { sealed, ...s } = await loadAi(sql);
    return { ...s, lost: !!sealed && !readable(sealed), ready: isReady(s), inner: config.innerHosts, spent: await spentSince(sql, (await monthOf(sql)).from) };
  });
  const price = z.number().min(0, 'Цена не бывает меньше нуля').max(10_000).nullable();
  const aiBody = z.object({
    /** Нет значения: оставить как есть. */
    enabled: z.boolean().optional(),
    provider: z.enum(['claude', 'other']), url: text(2000).default(''), model: text(200).min(1, 'Напишите модель'), key: z.string().trim().max(10_000).regex(/^[\x21-\x7e]*$/, 'В ключе недопустимые знаки').optional(),
    limit: z.number().min(1, 'Предел не меньше одного доллара').max(1_000_000).nullable(), priceIn: price, priceOut: price,
  });
  /** Настройки вместе с ключом: присланным или прежним, если он от того же адреса. */
  const sameAi = (old: AiConfig, b: Pick<AiConfig, 'provider' | 'url'>) => old.provider === b.provider && (b.provider !== 'other' || (URL.canParse(old.url) && new URL(old.url).origin === needUrl(b.url).origin));
  const merged = (old: AiConfig, { key, ...b }: z.infer<typeof aiBody>): AiConfig => {
    const url = b.provider === 'other' ? needUrl(b.url) : null;
    if (!sameAi(old, b) && old.hasKey && key === undefined) throw bad('Поставщик другой. Впишите его ключ, а если он не нужен, оставьте поле пустым', { key: 'Впишите ключ' });
    const sealed = key === undefined ? old.sealed : key ? sealSecret(key) : null;
    const next = { ...b, enabled: b.enabled ?? old.enabled, url: url ? b.url : '', sealed, hasKey: !!sealed };
    if ((b.priceIn === null) !== (b.priceOut === null)) throw bad('Впишите обе цены: за вход и за ответ', { [b.priceIn === null ? 'priceIn' : 'priceOut']: 'Впишите цену' });
    if (b.limit !== null && costOf(next, b.model, 1, 1) === null) throw bad('Чтобы следить за пределом расхода, нужна цена этой модели', { priceIn: 'Впишите цену', priceOut: 'Впишите цену' });
    return next;
  };
  app.put('/ai', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const b = read(aiBody, req.body);
    const old = await loadAi(sql);
    const next = merged(old, b);
    await sql.begin(async (tx) => {
      if (!sameAi(old, b)) await forgetPermits(tx, u, 'ai');
      await tx`insert into ai_settings (enabled, provider, url, model, key, month_limit, price_in, price_out, updated_by) values (${next.enabled}, ${next.provider}, ${next.url}, ${next.model}, ${next.sealed as Buffer | null}, ${next.limit}, ${next.priceIn}, ${next.priceOut}, ${u.id})
        on conflict (one) do update set enabled = excluded.enabled, provider = excluded.provider, url = excluded.url, model = excluded.model, key = excluded.key, month_limit = excluded.month_limit, price_in = excluded.price_in, price_out = excluded.price_out, updated_by = excluded.updated_by, updated_at = now()`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'ai', title: next.model, data: { ...(b.enabled === undefined ? {} : { enabled: next.enabled }), provider: next.provider, model: next.model, limit: next.limit, ...(b.key !== undefined ? { newKey: true } : {}) } });
      await updated(tx);
    });
    return { ok: true };
  });
  /** Выключатель отдельно от остального: сработать он должен сразу, даже если поставщик ещё не настроен. Пароль ещё раз нужен только для включения. */
  app.put('/ai/enabled', async (req) => {
    const u = need(req, 'settings');
    const { enabled } = read(z.object({ enabled: z.boolean() }), req.body);
    if (enabled) needFresh(req);
    await sql.begin(async (tx) => {
      const old = await loadAi(tx);
      if (old.enabled === enabled) return;
      await tx`insert into ai_settings (enabled, model, updated_by) values (${enabled}, ${old.model}, ${u.id}) on conflict (one) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`;
      await audit(tx, { userId: u.id, action: enabled ? 'enable' : 'disable', entity: 'ai', title: tr('ИИ внутри CRM') });
      await updated(tx);
    });
    return { ok: true };
  });
  app.post('/ai/check', async (req) => {
    need(req, 'settings');
    await needOn(sql);
    const s = merged(await loadAi(sql), read(aiBody, req.body));
    if (!isReady(s)) throw bad('Впишите ключ', { key: 'Впишите ключ' });
    needOutside();
    await checkAi(s);
    return { ok: true };
  });
  app.get('/ai/usage', async (req): Promise<AiUsage> => {
    need(req, 'settings');
    const q = read(z.object({ back: z.coerce.number().int().min(0).max(24).default(0) }), req.query);
    const m = await monthOf(sql, q.back);
    const list = await sql`select c.process_id, p.name, count(*)::int as calls, (count(*) filter (where c.status = 'failed'))::int as failed, sum(c.input_tokens)::float8 as input, sum(c.output_tokens)::float8 as output, sum(c.cost)::float8 as cost
      from ai_calls c left join processes p on p.id = c.process_id where c.at >= ${m.from} and c.at < ${m.to} group by c.process_id, p.name order by sum(c.cost) desc, p.name`;
    return { month: m.month, total: list.reduce((n, x) => n + x.cost, 0), items: list.map((x) => ({ processId: x.process_id, name: x.name ?? tr('Пробы и удалённые процессы'), calls: x.calls, failed: x.failed, input: x.input, output: x.output, cost: x.cost })) };
  });
  app.get('/ai/state', async (req): Promise<AiState> => {
    await builds(me(req));
    const { processId } = read(z.object({ processId: uuid.optional() }), req.query);
    const permits = processId ? await sql<{ target: string; ref: Ref }[]>`select target, ref from give_permits where process_id = ${processId}` : [];
    return { ...(await aiState(sql)), money: await choiceOf(sql, 'aiMoney'), permits: permits.map(({ target, ref }) => ({ target, ref })) };
  });
  app.post('/ai/try', async (req) => {
    const u = me(req);
    await builds(u);
    const b = read(z.object({ processId: uuid.nullish(), step: z.unknown(), values: z.array(z.object({ ref: text(200), name: text(300), value: z.string().max(50_000) })).max(100), talk: z.string().max(50_000).default('') }), req.body);
    const step = readAiStep(b.step);
    if (!step.task.trim() || !step.fill.length) throw bad('Напишите задание и добавьте хотя бы одно поле');
    return tryAi(sql, step, b.values, b.talk, { userId: u.id, processId: b.processId });
  });

  // ——— Личные данные наружу ———

  app.get('/connections/asks', async (req) => listAsks(sql, need(req, 'settings')));
  app.post('/connections/permits', { config: { fresh: true } }, async (req) => {
    const u = me(req);
    if (!isAdmin(u.access)) throw forbidden('Передавать личные данные наружу разрешает только администратор');
    const b = read(z.object({ processId: uuid, target: text(60), ref: text(200), allow: z.boolean() }), req.body);
    const ask = (await listAsks(sql, u)).find((a) => a.processId === b.processId && a.target === b.target);
    const field = ask?.fields.find((f) => f.ref === b.ref);
    if (!ask || !field) throw conflict('Процесс больше не просит передавать это значение. Обновите страницу');
    await sql.begin(async (tx) => {
      if (b.allow) await tx`insert into give_permits (process_id, target, ref, given_by) values (${b.processId}, ${b.target}, ${b.ref}, ${u.id}) on conflict do nothing`;
      else await tx`delete from give_permits where process_id = ${b.processId} and target = ${b.target} and ref = ${b.ref}`;
      await audit(tx, { userId: u.id, action: b.allow ? 'allow' : 'forbid', entity: 'give', entityId: b.processId, title: tr('{name}: «{field}» для {to}', { name: ask.name, field: field.name, to: ask.to }) });
      await updated(tx);
    });
    return { ok: true };
  });
}
