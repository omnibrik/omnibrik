// Стенд для шаблонов бизнеса: шаблон стоит на пустой системе, у каждой роли свой человек, а строки читаются по ключам полей из документа.
// Время настоящее: чтобы наступил нужный день, дату строки двигают (move), а потом зовут проверку дат (tick).
import assert from 'node:assert/strict';
import type { CatalogAnswers, CatalogMade, CatalogPlan } from '@crm/shared/config/catalog';
import type { Plan } from '@crm/shared/config/doc';
import { checkDef } from '@crm/shared/publish';
import { NO_BASE } from '@crm/shared/rights';
import { loadUser } from '../src/core/access.ts';
import { channelsIdle, registerChannel } from '../src/core/channels.ts';
import { refreshLang } from '../src/core/lang.ts';
import { dateTick } from '../src/modules/engine/dates.ts';
import { eachIdle } from '../src/modules/engine/each.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type Client, type Reply, type TestApp } from './helpers.ts';

export const ok = async <T = any>(r: Promise<Reply<T>>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
/** День по Гринвичу. У компании на стенде то же число, см. empty. */
export const day = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export type Data = Record<string, any>;
export interface Row {
  id: string;
  version: number;
  data: Data;
}

/** Канал связи с клиентом. Пока его нет, все сообщения идут по ветке «Не вышло»: так система живёт с первого дня. */
export function phone(): { sent: { to: string; text: string }[]; off: () => void } {
  const sent: { to: string; text: string }[] = [];
  let on = true;
  let n = 0;
  registerChannel({
    id: 'probe', name: 'Проверочный канал', icon: 'phone', address: 'phone', first: true, limits: { text: 1000, files: 0, fileSize: 0 }, ready: async () => on,
    send: async (m: { address: string; text: string }) => { sent.push({ to: m.address, text: m.text }); return { externalId: `out-${++n}` }; },
  } as never);
  return { sent, off: () => { on = false; } };
}

export class Stand {
  readonly t: TestApp;
  /** Люди по ключам ролей: s.as.helper. */
  readonly as: Record<string, Client> = {};
  /** Каждый клиент приходит со своего адреса: иначе сработает предел заявок с одного. */
  private guests = 0;
  constructor(t: TestApp) { this.t = t; }

  static async empty(): Promise<Stand> {
    const t = await testApp({ empty: true });
    // У компании всегда вечер, а число то же, что по Гринвичу. Иначе ночью и утром процессы, которые ждут «сегодня в 10:00», до своего часа не доживут.
    const shift = Math.min(14, 21 - new Date().getUTCHours());
    // Выходных на стенде нет: напоминание «за рабочий день» не должно зависеть от того, в какой день недели запустили тест.
    const zone = { days: [1, 2, 3, 4, 5, 6, 7], timezone: shift ? `Etc/GMT${shift > 0 ? '-' : '+'}${Math.abs(shift)}` : 'UTC' };
    await t.sql`insert into settings (key, value) values ('workdays', ${t.sql.json(zone)}) on conflict (key) do update set value = settings.value || excluded.value`;
    await refreshLang(t.sql);
    return new Stand(t);
  }
  /** Шаблон на пустой системе, все процессы опубликованы, у каждой названной роли есть человек. Администратор задач не делает. */
  static async of(templateId: string, roles: string[], { noon, ...o }: { examples?: boolean; noon?: boolean } = {}): Promise<Stand> {
    const s = await Stand.empty();
    if (noon) await s.noon();
    // Не поставился: система закрывается сразу, иначе тест висит на её соединениях.
    try { await s.install({ templateId, ...o }); } catch (e) { await s.close(); throw e; }
    for (const r of roles) await s.person(r);
    return s;
  }
  /** Пояс компании, в котором сейчас два часа дня: процесс «накануне в 12:00» свой час уже прошёл, когда бы тест ни запустили. Ставится до шаблона. */
  async noon(): Promise<void> {
    const shift = 14 - new Date().getUTCHours();
    const { workdays } = await ok(this.t.admin.get('/settings'));
    await ok(this.t.admin.put('/settings', { workdays: { ...workdays, timezone: shift ? `Etc/GMT${shift > 0 ? '-' : '+'}${Math.abs(shift)}` : 'UTC' } }));
  }
  /** Процессы из каталога на пустой системе, как их берут по одному. Роли создал сам каталог, author это обычный сотрудник, которому открыли запуск, а bases ему видны. */
  static async shelf(ids: string[], roles: string[], o: { numbers?: Record<string, Record<string, number | string>>; bases?: string[] } = {}): Promise<Stand> {
    const s = await Stand.empty();
    for (const id of ids) await s.take(id, o.numbers?.[id] ? { numbers: o.numbers[id] } : {});
    assert.deepEqual(await s.issues(), []);
    for (const r of roles) await s.person(r);
    await s.worker('author', ids, o.bases);
    return s;
  }
  /** Все ожидания по времени закончились прямо сейчас. */
  async skip(): Promise<void> {
    await this.t.sql`update timers set fire_at = now() where done_at is null and kind <> 'schedule' and isfinite(fire_at)`;
    await this.rest();
  }
  /** Час расписания наступил. */
  async clock(): Promise<void> {
    // Расписание ставит публикация, и делает она это в фоне.
    await this.rest();
    await this.t.sql`update timers set fire_at = now() where done_at is null and kind = 'schedule'`;
    await this.rest();
  }
  close = () => this.t.close();
  /** Дождаться фоновой работы. Шаг «Для каждой строки» идёт порциями, а сообщение клиенту уходит само, и процесс ждёт его судьбы: обычного ожидания им мало. */
  async rest(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      await this.t.settle();
      await channelsIdle();
      const [{ n }] = await this.t.sql`select ((select count(*) from each_passes where status = 'run') + (select count(*) from outbox where done_at is null and run_at <= now())
        + (select count(*) from client_messages where status in ('queued', 'sending') and next_at <= now()))::int as n`;
      if (!n) return;
      await eachIdle();
    }
  }

  async install(target: object, by: Client = this.t.admin): Promise<Plan & Record<string, any>> {
    const p = await ok<Plan & Record<string, any>>(by.post('/config/plan', { publish: true, ...target }));
    assert.deepEqual(p.problems, []);
    await ok(by.post('/config/apply', { publish: true, ...target, stamp: p.stamp }));
    return p;
  }
  async person(role: string, name?: string): Promise<Client> { return (this.as[role] = await this.t.user({ roles: [role], ...(name ? { name } : {}) })); }
  /** Обычный сотрудник со своей ролью: ему открыт только запуск этих процессов, а базы, если названы, на просмотр. */
  async worker(name: string, processes: string[], bases: string[] = []): Promise<Client> {
    const { id } = await ok(this.t.admin.post('/roles', { name: `Роль ${name}` }));
    for (const key of processes) await ok(this.t.admin.put('/grants', { roleId: id, object: 'process', objectId: await this.process(key), rights: { start: true, watch: 'own', edit: false } }));
    for (const key of bases) await ok(this.t.admin.put('/grants', { roleId: id, object: 'base', objectId: await this.base(key), rights: { ...NO_BASE, view: 'all' } }));
    const user = await this.t.user({ roles: [], name });
    await this.t.sql`insert into user_roles (user_id, role_id) values (${user.id}, ${id})`;
    return (this.as[name] = user);
  }
  /** Войти под тем, кого завёл сам процесс. */
  async enter(userId: string): Promise<Client> {
    const { hashPassword } = await import('../src/core/security.ts');
    const [{ login }] = await this.t.sql`update users set password_hash = ${await hashPassword('proba-12345')}, must_change_password = false where id = ${userId} returning login`;
    const r = await this.t.app.inject({ method: 'POST', url: '/api/login', payload: { login, password: 'proba-12345' } });
    assert.equal(r.statusCode, 200, r.body);
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') => async (url: string, body?: unknown): Promise<Reply> => {
      const x = await this.t.app.inject({ method, url: `/api${url}`, headers: { cookie, 'x-crm': '1' }, ...(body === undefined ? {} : { payload: body as object }) });
      return { status: x.statusCode, body: String(x.headers['content-type']).includes('json') ? x.json() : x.body };
    };
    return { id: userId, cookie, get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE') };
  }
  /** Файл, который человек приложит к форме. */
  async file(who: Client): Promise<string> {
    const boundary = 'crm';
    const r = await this.t.app.inject({
      method: 'POST', url: '/api/files', headers: { cookie: who.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nчек\r\n--${boundary}--\r\n`,
    });
    assert.ok(r.statusCode < 300, r.body);
    return r.json().id;
  }
  /** Процесс из каталога: создан, проверен и опубликован. */
  async take(id: string, body: CatalogAnswers = {}): Promise<CatalogMade & { plan: CatalogPlan }> {
    const plan = await ok<CatalogPlan>(this.t.admin.post(`/catalog/${id}/plan`, body));
    assert.deepEqual(plan.plan.problems, []);
    const made = await ok<CatalogMade>(this.t.admin.post(`/catalog/${id}/create`, { ...body, stamp: plan.plan.stamp }));
    const [{ draft_rev: rev }] = await this.t.sql`select draft_rev from processes where id = ${made.id}`;
    await ok(this.t.admin.post(`/processes/${made.id}/publish`, { rev }));
    return { ...made, plan };
  }
  /** Что проверка говорит о каждом опубликованном процессе. Предупреждения про неподключённую связь и невыбранную валюту честные: система ещё пустая. */
  async issues(): Promise<string[]> {
    const { access } = (await loadUser(this.t.sql, this.t.admin.id))!;
    const out: string[] = [];
    for (const p of await this.t.sql`select id, name, draft from processes where archived_at is null`) for (const i of checkDef(p.draft, await loadWorld(this.t.sql, access, p.id)).issues) if (!/подключает администратор|выберите основную валюту/.test(i.text)) out.push(`${p.name}: ${i.text}`);
    return out;
  }

  // ——— Базы ———
  base = async (key: string): Promise<string> => (await this.t.sql`select object_id as id from config_keys where scope = 'bases' and key = ${key}`)[0].id;
  async names(base: string): Promise<Map<string, string>> {
    return new Map((await this.t.sql<{ key: string; id: string }[]>`select key, object_id as id from config_keys where scope = ${`bases/${await this.base(base)}/fields`}`).map((r) => [r.key, r.id]));
  }
  async keyed(base: string, data: Data): Promise<Data> {
    const ids = await this.names(base);
    return Object.fromEntries(Object.entries(data).map(([k, v]) => { assert.ok(ids.has(k), `В базе ${base} нет поля ${k}`); return [ids.get(k)!, v]; }));
  }
  /** Строки базы, поля по ключам документа. who: глазами человека, обычно прямо из таблицы. */
  async rows(base: string, who?: Client): Promise<Row[]> {
    const back = new Map([...(await this.names(base))].map(([k, id]) => [id, k]));
    const own = (r: Row): Row => ({ id: r.id, version: r.version, data: Object.fromEntries(Object.entries(r.data).map(([k, v]) => [back.get(k) ?? k, v])) });
    if (!who) return (await this.t.sql<Row[]>`select id, version, data from rows where base_id = ${await this.base(base)} and deleted_at is null order by created_at, id`).map(own);
    const r = await ok(who.post(`/bases/${await this.base(base)}/query`, {}));
    return (r.rows as Row[]).map(own);
  }
  async add(base: string, data: Data, who: Client = this.t.admin): Promise<string> {
    const { row } = await ok(who.post(`/bases/${await this.base(base)}/rows`, { data: await this.keyed(base, data) }));
    await this.rest();
    return row.id;
  }
  async edit(base: string, id: string, data: Data, who: Client = this.t.admin): Promise<void> {
    const [{ version }] = await this.t.sql`select version from rows where id = ${id}`;
    await ok(who.patch(`/rows/${id}`, { version, data: await this.keyed(base, data) }));
    await this.rest();
  }
  /** Подвинуть дату строки мимо правил: через сколько часов от этой минуты она наступит. Для дня без времени назовите сам день. */
  async move(base: string, id: string, field: string, to: number | string): Promise<void> {
    const value = typeof to === 'string' ? to : new Date(Date.now() + to * 3_600_000).toISOString();
    await this.t.sql`update rows set data = jsonb_set(data, ${[(await this.names(base)).get(field)!]}, to_jsonb(${value}::text)), updated_at = now() where id = ${id}`;
  }
  /** Проверка дат, как её делает сервер каждую минуту. Окно начинается два дня назад: у процессов со временем «10:00» нужный час уже прошёл. */
  async tick(): Promise<void> {
    // Первая проверка нового процесса только запоминает, с какого часа начинать.
    await dateTick(this.t.sql);
    await this.t.sql`update date_checks set until = now() - interval '2 days'`;
    await dateTick(this.t.sql);
    await this.rest();
  }

  // ——— Заявки и задачи ———
  process = async (key: string): Promise<string> => (await this.t.sql`select object_id as id from config_keys where scope = 'processes' and key = ${key}`)[0].id;
  async start(key: string, data: Data, who: Client): Promise<string> {
    const r = await ok(who.post(`/processes/${await this.process(key)}/start`, { data }));
    await this.rest();
    return r.id;
  }
  /** Так заявку подаёт клиент: без входа, по ссылке. */
  async link(key: string, data: Data): Promise<{ status: number; body: any }> {
    const [{ token }] = await this.t.sql`select token from process_links where process_id = ${await this.process(key)}`;
    const r = await this.t.app.inject({ method: 'POST', url: `/api/start/${token}`, payload: { data }, remoteAddress: `10.0.0.${++this.guests}` });
    await this.rest();
    return { status: r.statusCode, body: r.json() };
  }
  /** Свободное время, как его видит клиент по ссылке. */
  async open(key: string, field: string, q: Record<string, string> = {}): Promise<string[]> {
    const [{ token }] = await this.t.sql`select token from process_links where process_id = ${await this.process(key)}`;
    const r = await this.t.app.inject({ url: `/api/start/${token}/slots?${new URLSearchParams({ field, ...q })}`, remoteAddress: `10.0.1.${++this.guests}` });
    assert.equal(r.statusCode, 200, r.body);
    return (r.json().days as { times: string[] }[]).flatMap((d) => d.times);
  }
  tasks = async (who: Client): Promise<any[]> => ok(who.get('/tasks'));
  /** Единственная задача человека, где есть эти слова. */
  async task(who: Client, words: string): Promise<any> {
    const list = await this.tasks(who);
    const found = list.filter((x) => JSON.stringify(x).toLowerCase().includes(words.toLowerCase()));
    assert.equal(found.length, 1, `Задача «${words}»: ${JSON.stringify(list.map((x) => x.title))}`);
    return found[0];
  }
  async done(who: Client, words: string, data: Data = {}): Promise<void> {
    const { id } = await this.task(who, words);
    await ok(who.post(`/tasks/${id}/complete`, { data }));
    await this.rest();
  }
  async decide(who: Client, words: string, yes: boolean, comment = 'Причина'): Promise<void> {
    const { id } = await this.task(who, words);
    await ok(who.post(`/tasks/${id}/decide`, { ok: yes, ...(yes ? {} : { comment }) }));
    await this.rest();
  }
  /** Заявки по порядку: процесс, статус и чем закончилась. */
  requests = async (): Promise<{ id: string; process: string; title: string; status: string; result: string | null; error: string | null }[]> =>
    [...await this.t.sql`select r.id, k.key as process, r.title, r.status, r.result, r.error from requests r left join config_keys k on k.scope = 'processes' and k.object_id = r.process_id::text order by r.created_at, r.id`] as never;
  /** Заявки, которые встали с ошибкой. */
  broken = async (): Promise<string[]> => (await this.requests()).filter((r) => r.error || r.status === 'error').map((r) => `${r.process}: ${r.error}`);
  /** Операции в финансах: вид и сумма. */
  money = async (): Promise<[string, number][]> => (await this.t.sql`select kind, amount from operations where cancelled_at is null order by no`).map((r) => [r.kind, Number(r.amount)]);
  notices = async (who: Client): Promise<string[]> => (await ok<{ text: string }[]>(who.get('/notifications'))).map((x) => x.text);
  /** Свободное время поля формы процесса или базы. */
  free = async (field: string, q: Record<string, string> = {}, who: Client = this.t.admin): Promise<string[]> => ((await ok(who.get(`/slots?${new URLSearchParams({ field, ...q })}`))).days as { times: string[] }[]).flatMap((d) => d.times);
}
