// Нагрузка: триста сотрудников с открытыми вкладками работают одновременно. Запросы идут по часам, а не по готовности ответа,
// поэтому медленный сервер не получает поблажки: ожидание в очереди тоже входит в замер.
//   CRM_DB=crm_load node server/scripts/load/run.ts [адрес] [секунд] [запросов в секунду]
// Базу готовит fill.ts, сервер запускается отдельно на той же базе.
import http from 'node:http';
import { connect } from '../../src/db.ts';
import { enter, needLoadBase, PEOPLE, type Visitor } from './people.ts';

const [url = 'http://127.0.0.1:4141', seconds = '45', rate = '200'] = process.argv.slice(2);
/** Первые секунды сервер разогревается: они не считаются. */
const WARM = 5;
const LATE = 300;
needLoadBase();
const sql = connect(undefined, 2);

interface Person extends Visitor {
  tasks: { id: string; kind: string; processId: string; assigneeId: string | null }[];
  requests: string[];
  rows: { id: string; version: number }[];
}
const id = async (table: string, key: string) => (await sql<{ id: string }[]>`select id from ${sql(table)} where key = ${key}`)[0].id;
const [services, accounts, orders, issue, assign] = [await id('bases', 'services'), await id('bases', 'accounts'), await id('bases', 'orders'), await id('processes', 'service_tasks'), await id('processes', 'assignment')];
const ready = (await sql<{ id: string }[]>`select id from rows where base_id = ${services} and data ->> 'srv_status' = 'ready' order by no limit 500`).map((r) => r.id);
const reports = (await sql<{ id: string }[]>`select id from reports where archived_at is null order by created_at limit 8`).map((r) => r.id);
const people: Person[] = (await Promise.all(Object.keys(PEOPLE).map((role) => enter(sql, role, 1000)))).flat().slice(0, 300).map((v) => ({ ...v, tasks: [], requests: [], rows: [] }));
const by = (...roles: string[]) => people.filter((p) => roles.includes(p.role));

const agent = new http.Agent({ keepAlive: true, maxSockets: 400 });
function ask(p: Visitor, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((done, fail) => {
    const req = http.request(`${url}/api${path}`, { agent, method, timeout: 30_000, headers: { cookie: p.cookie, 'x-crm': '1', ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (x: Buffer) => parts.push(x)).on('error', fail).on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        done({ status: res.statusCode ?? 0, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('нет ответа 30 секунд'))).on('error', fail).end(payload ?? undefined);
  });
}

const any = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];
const c = (field: string, op: string, value: unknown) => ({ id: field, field, op, value });
const all = (...items: object[]) => ({ match: 'all', items });
type Did = Promise<{ status: number; body: any }> | null;
interface Act {
  name: string;
  /** Сколько таких из ста. */
  share: number;
  who: Person[];
  run: (p: Person) => Did;
}
const look = (base: string, body: () => object) => (p: Person): Did => ask(p, 'POST', `/bases/${base}/query`, body()).then((r) => {
  if (r.status === 200 && base === orders) p.rows = r.body.rows;
  return r;
});
const [watchers, juniors, testers, sellers] = [by('lead', 'tester'), by('junior'), by('tester'), by('sales')];
const ACTS: Act[] = [
  { name: 'список строк: открытие', share: 9, who: watchers, run: look(accounts, () => ({})) },
  { name: 'список строк: фильтр и порядок', share: 7, who: watchers, run: look(accounts, () => ({ filter: all(c('acc_status', 'eq', 'active'), c('acc_country', 'eq', any(['de', 'gb', 'pl', 'tr']))), sort: [{ field: 'acc_name' }] })) },
  { name: 'список строк: свои заказы', share: 6, who: sellers, run: look(orders, () => ({ filter: all(c('ord_payment', 'eq', 'paid')), sort: [{ field: 'ord_amount', desc: true }] })) },
  { name: 'поиск по базе', share: 3, who: watchers, run: look(accounts, () => ({ search: `аккаунт ${any(['12', '455', '7790', '90'])}` })) },
  { name: 'мои задачи', share: 15, who: people, run: (p) => ask(p, 'GET', '/tasks').then((r) => {
    if (r.status === 200) p.tasks = r.body;
    return r;
  }) },
  { name: 'открыть задачу', share: 8, who: people, run: (p) => (p.tasks.length ? ask(p, 'GET', `/tasks/${any(p.tasks).id}`) : null) },
  { name: 'заявки', share: 9, who: people, run: (p) => ask(p, 'GET', `/requests?${any(['', 'status=open&', 'mine=1&'])}limit=50`).then((r) => {
    if (r.status === 200) p.requests = r.body.items.map((x: { id: string }) => x.id);
    return r;
  }) },
  { name: 'открыть заявку', share: 6, who: people, run: (p) => (p.requests.length ? ask(p, 'GET', `/requests/${any(p.requests)}`) : null) },
  { name: 'кто я и меню', share: 8, who: people, run: (p) => ask(p, 'GET', '/me') },
  { name: 'справочники', share: 3, who: people, run: (p) => ask(p, 'GET', '/directory') },
  { name: 'уведомления', share: 7, who: people, run: (p) => ask(p, 'GET', '/notifications') },
  { name: 'главная', share: 2, who: people, run: (p) => ask(p, 'GET', '/home') },
  { name: 'отчёт', share: 3, who: by('findir'), run: (p) => ask(p, 'POST', `/data/reports/${any(reports)}/run`, {}) },
  { name: 'запуск с выдачей 20 строк', share: 4, who: juniors, run: (p) => ask(p, 'POST', `/processes/${issue}/start`, { data: { jt_service: [any(ready)] } }) },
  { name: 'поручение', share: 2, who: watchers, run: (p) => ask(p, 'POST', `/processes/${assign}/start`, { data: { as_who: any(juniors).id, as_what: 'Позвонить клиенту' } }) },
  { name: 'сдать задачу', share: 4, who: juniors, run: (p) => {
    const t = p.tasks.find((x) => x.kind === 'task' && x.assigneeId === p.id);
    if (!t) return null;
    p.tasks = p.tasks.filter((x) => x !== t);
    return ask(p, 'POST', `/tasks/${t.id}/complete`, { data: t.processId === issue ? { jt_result: 'Готово' } : { as_result: 'Готово' } });
  } },
  { name: 'проверить задачу', share: 1, who: testers, run: (p) => {
    const t = p.tasks.find((x) => x.kind === 'task' && x.processId === issue);
    if (!t) return null;
    for (const x of testers) x.tasks = x.tasks.filter((y) => y.id !== t.id);
    return ask(p, 'POST', `/tasks/${t.id}/complete`, { data: { jt_mark: 'ok' } });
  } },
  { name: 'новая строка', share: 1.5, who: sellers, run: (p) => ask(p, 'POST', `/bases/${orders}/rows`, { data: { ord_buyer: `Покупатель ${Math.random()}`, ord_type: 'key', ord_payment: 'waiting' } }) },
  { name: 'правка строки', share: 1.5, who: sellers, run: (p) => {
    if (!p.rows.length) return null;
    const row = any(p.rows);
    return ask(p, 'PATCH', `/rows/${row.id}`, { data: { ord_payment: any(['paid', 'waiting', 'failed']) }, version: row.version }).then((r) => {
      if (r.status === 200) row.version++;
      return r;
    });
  } },
];

// У каждого открыта вкладка с живыми обновлениями.
let pushed = 0;
const tabs = people.map((p) => {
  const req = http.request(`${url}/api/stream`, { agent: false, headers: { cookie: p.cookie } }, (res) => res.setEncoding('utf8').on('data', (x: string) => (pushed += x.split('data:').length - 1)).on('error', () => {}));
  return req.on('error', () => {}).end() && req;
});
for (const p of people) if (Math.random() < 0.5) p.tasks = (await ask(p, 'GET', '/tasks')).body;

const times = new Map<string, number[]>();
/** Те же ответы по порядку: видно, был ли сбой в одном месте или медленно всё время. */
const later: number[][] = [];
const wrong = new Map<string, number>();
const sum = ACTS.reduce((n, a) => n + a.share, 0);
const choose = (): Act => {
  let x = Math.random() * sum;
  return ACTS.find((a) => (x -= a.share) < 0) ?? ACTS[0];
};
const waiting = new Set<Promise<void>>();
function one(at: number, counts: boolean): void {
  for (let tries = 0; tries < 20; tries++) {
    const act = choose();
    const did = act.run(any(act.who));
    if (!did) continue;
    const work: Promise<void> = did.then((r) => {
      // Двое взяли одну задачу или строку: второму честно отказали. Это не сбой.
      if (r.status >= 400 && r.status !== 409) throw new Error(`${r.status} ${r.body?.error?.message ?? ''}`);
      if (!counts) return;
      const ms = performance.now() - at;
      if (!times.has(act.name)) times.set(act.name, []);
      times.get(act.name)!.push(ms);
      (later[Math.floor((at - start) / 1000) - WARM] ??= []).push(ms);
    }).catch((e: Error) => {
      const text = `${act.name}: ${e.message}`;
      if (counts) wrong.set(text, (wrong.get(text) ?? 0) + 1);
    }).finally(() => waiting.delete(work));
    waiting.add(work);
    return;
  }
}
const total = (WARM + Number(seconds)) * Number(rate);
const start = performance.now();
await new Promise<void>((done) => {
  let sent = 0;
  const timer = setInterval(() => {
    for (const now = performance.now(); sent < total && start + (sent * 1000) / Number(rate) <= now; sent++) one(start + (sent * 1000) / Number(rate), sent >= WARM * Number(rate));
    if (sent < total) return;
    clearInterval(timer);
    done();
  }, 5);
});
await Promise.all(waiting);
const spent = (performance.now() - start) / 1000;
for (const t of tabs) t.destroy();
agent.destroy();

const at = (list: number[], share: number) => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * share))]);
const line = (name: string, list: number[]) => {
  list.sort((a, b) => a - b);
  return { 'Действие': name, 'Запросов': list.length, 'половина, мс': at(list, 0.5), '95%, мс': at(list, 0.95), '99%, мс': at(list, 0.99), 'дольше всего, мс': at(list, 1) };
};
const every = [...times.values()].flat();
console.table([...ACTS.filter((a) => times.has(a.name)).map((a) => line(a.name, times.get(a.name)!)), line('ВСЕГО', every)]);
console.log(`95% по секундам, мс: ${Array.from(later, (list) => (list ? at(list.sort((a, b) => a - b), 0.95) : '–')).join(' ')}`);
const errors = [...wrong.values()].reduce((a, b) => a + b, 0);
const [{ late }] = await sql<{ late: number }[]>`select coalesce(extract(epoch from now() - min(run_at)), 0)::int as late from outbox where done_at is null and run_at <= now()`;
console.log(`${Math.round(total / spent)} запросов в секунду, людей ${people.length}, живых обновлений ${pushed}, ошибок ${errors}, очередь событий отстаёт на ${late} с`);
for (const [text, n] of [...wrong].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${n} × ${text}`);
await sql.end();
process.exitCode = errors || at(every.sort((a, b) => a - b), 0.95) >= LATE ? 1 : 0;
