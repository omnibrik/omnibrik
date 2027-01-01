// Компания для life.test.ts: сорок человек, четыре команды, полное наполнение, склад и несколько своих процессов.
// Всё заводится через сервер от имени администратора и сотрудников.
import assert from 'node:assert/strict';
import { noRights } from '@crm/shared/operations';
import type { ProcessDef, Step } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { chance, type Chance, type Person, type Reply, type Stand, until } from './life-kit.ts';

/** Что проверяет стенд после каждой пачки действий. */
export interface Hit { who: Person; tag: string; url: string }
export interface Made { ok: number; unknown: number }

/** Метка в тексте: по ней видно, сколько раз дело сделано и кто прочитал чужое. owner: номера людей, которым это открыто. */
const MARK = /⟦(\w+)#(\d+)(?::([\d,]*))?⟧/g;
const words = (r: Reply) => String((r.body as { error?: { message?: string } } | null)?.error?.message ?? '');

export class World {
  L: Stand;
  rnd: Chance;
  people: Person[] = [];
  admin!: Person;
  id: Record<string, string> = {};
  /** Сколько раз сервер подтвердил каждое дело с меткой. */
  made = new Map<string, Made>();
  /** Метки запросов с ключом от повторов: сколько бы раз ни прислали, сделано должно быть один раз. */
  once = new Map<string, boolean>();
  hits: Hit[] = [];
  /** Ответы людям, у которых входа быть не должно, и отказы тем, у кого он есть. */
  doors: { who: Person; url: string; status: number }[] = [];
  problems: string[] = [];
  /** Ссылки для людей без входа: форма шага. Открывают их и вовремя, и слишком поздно. */
  links: string[] = [];
  /** Адреса для ответа, которые CRM дала стороннему сервису. */
  answers: string[] = [];
  times = new Map<string, { at: number; ms: number }[]>();
  counts = new Map<string, Record<string, number>>();
  /** Занятая память каждого процесса после уборки, от раза к разу. */
  heap = new Map<number, number[]>();
  acts = 0;
  twice = 0;
  step = 0;
  /** Дни, в которые ночное расписание обязано было сработать: часы прошли через 02:30, и процесс был включён. */
  nights = new Set<string>();
  /** Что лежало в закрытых месяцах, когда их закрыли. */
  books = new Map<string, string>();
  /** Прожитые мгновения по времени компании. */
  moments: string[] = [];
  /** Дни, в которые часы прыгнули на сутки и дольше: расписание сначала догоняет пропущенное, а потом начинает своё. */
  jumped = new Set<string>();
  /** Дни, когда меняли часовой пояс: расписание могло начаться в тот же день по обоим поясам. */
  shifted = new Set<string>();
  /** Какой пояс был у компании и с какого мига. */
  private belts = [{ at: 0, zone: 'Europe/Berlin' }];
  zone(next?: string): string {
    if (next) this.belts.push({ at: this.L.now(), zone: next });
    return this.belts.at(-1)!.zone;
  }
  /** День по часам компании, какими они были тогда. */
  dayOf = (at: Date): string => at.toLocaleDateString('sv-SE', { timeZone: this.belts.findLast((b) => b.at <= at.getTime())!.zone });
  private marks = 0;
  /** Каждое десятое дело человек делает дважды: двойное нажатие, вторая вкладка, повтор после обрыва. */
  doubles = 0;
  constructor(L: Stand, seed: number) {
    this.L = L;
    this.rnd = chance(seed);
  }

  n = (p: Person) => this.people.indexOf(p);
  mark(kind: string, open: Person[] = []): string {
    return `⟦${kind}#${++this.marks}${open.length ? `:${open.map(this.n).join(',')}` : ''}⟧`;
  }
  say(text: string): void {
    // Одно и то же видно на каждой сверке: хватает первого раза.
    const bare = (x: string) => x.replace(/,? \(?шаг \d+\)?/, '');
    if (this.problems.length < 200 && !this.problems.some((x) => bare(x) === bare(text))) this.problems.push(text);
  }
  private look(p: Person | null, url: string, method: string, r: Reply & { ms: number }): void {
    const at = url.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, ':id').replace(/\/(x|start|answer)\/[\w-]+/, '/$1/:token').replace(/\/\d[\d-]*(?=\/|$)/g, '/:n');
    const name = `${method} ${at}`;
    if (r.status > 0 && r.status < 400 && this.L.calm()) (this.times.get(name) ?? this.times.set(name, []).get(name)!).push({ at: this.step, ms: r.ms });
    const c = this.counts.get(name) ?? {};
    c[r.status] = (c[r.status] ?? 0) + 1;
    this.counts.set(name, c);
    if (this.L.calm() && (r.status === 0 || r.status >= 500)) this.say(`${name}: ответ ${r.status} «${words(r)}» у ${p?.login ?? 'человека снаружи'}, шаг ${this.step}`);
    if (!p) return;
    if (r.status > 0) this.doors.push({ who: p, url: name, status: r.status });
    if (r.status !== 200 || !r.body) return;
    for (const m of JSON.stringify(r.body).matchAll(MARK)) this.hits.push({ who: p, tag: m[0], url: name });
  }
  async raw(p: Person | null, method: string, url: string, body?: unknown, o: { address?: string; form?: FormData; headers?: Record<string, string> } = {}): Promise<Reply> {
    const go = async (): Promise<Reply> => {
      const key = p?.cookie;
      const r = await this.L.send(method, url, { cookie: key, body, ...o });
      // Пока запрос шёл, соседний подтвердил вход паролем, и ключ сменился. Сайт в таком случае повторяет запрос с новым ключом.
      if (r.status === 401 && p && p.works && (await until('новый ключ', 1, () => p.cookie !== key).then(() => true, () => false))) return go();
      if (p) for (const line of r.cookies) {
        const [k, v] = line.split(';')[0].split('=');
        if (k === 'crm_session' && v) p.cookie = `crm_session=${v}`;
      }
      this.look(p, url, method, r);
      return r;
    };
    let r = await go();
    // Важное сервер просит подтвердить паролем: сайт спрашивает его сам и повторяет запрос.
    if (p && r.status === 403 && (r.body as { error?: { code?: string } })?.error?.code === 'prove') {
      const sure = await this.L.send('POST', '/signin/prove', { cookie: p.cookie, body: { password: p.password } });
      for (const line of sure.cookies) {
        const [k, v] = line.split(';')[0].split('=');
        if (k === 'crm_session' && v) p.cookie = `crm_session=${v}`;
      }
      if (sure.status === 200) r = await go();
    }
    return r;
  }
  get = <T = any>(p: Person, url: string): Promise<Reply<T>> => this.raw(p, 'GET', url);
  /**
   * Дело, которое что-то меняет. Иногда уходит дважды сразу. mark: метка того, что при этом появится.
   * Возвращает удачный ответ, если был хоть один.
   */
  async act(p: Person | null, method: string, url: string, body: unknown = {}, o: { mark?: string; address?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
    this.acts++;
    const again = this.rnd.odds(this.doubles);
    if (again) this.twice++;
    const all = await Promise.all(Array.from({ length: again ? 2 : 1 }, () => this.raw(p, method, url, body, o)));
    if (o.mark) {
      const m = this.made.get(o.mark) ?? { ok: 0, unknown: 0 };
      for (const r of all) if (r.status === 200) m.ok++; else if (r.status === 0 || r.status >= 500) m.unknown++;
      this.made.set(o.mark, m);
    }
    return all.find((r) => r.status === 200) ?? all[0];
  }
  async ok(p: Person, method: string, url: string, body?: unknown): Promise<any> {
    const r = await this.raw(p, method, url, body);
    assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)?.slice(0, 1500)}`);
    return r.body;
  }
  with = (...roles: string[]): Person[] => this.people.filter((p) => p.works && roles.some((r) => p.roles.has(r)));

  /** Кто сейчас работает, в какой команде и с какими ролями: по базе. */
  async sync(): Promise<void> {
    const list = await this.L.sql<{ id: string; status: string; team: string | null; roles: string[] }[]>`select u.id, u.status, t.name as team, array(select coalesce(r.key, r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id) as roles from users u left join teams t on t.id = u.team_id`;
    for (const u of list) {
      const p = this.people.find((x) => x.id === u.id);
      if (!p) continue;
      p.works = u.status === 'active';
      p.team = u.team;
      p.roles = new Set(u.roles);
    }
  }
  /** Можно ли этому человеку такое прочитать. */
  may(p: Person, tag: string): boolean {
    const [, kind, , open] = new RegExp(MARK.source).exec(tag)!;
    const named = (open ?? '').split(',').filter(Boolean).map(Number).includes(this.n(p));
    if (kind === 'talk') return named;
    if (kind === 'pass') return false;
    if (p.roles.has('admin')) return true;
    const has = (...r: string[]) => r.some((x) => p.roles.has(x));
    if (kind === 'op') return has('finance', 'findir', 'keeper');
    if (kind === 'pers') return named || has('hr');
    if (kind === 'pay') return named || has('finance', 'findir', 'lead');
    // Премии идут процессом «Сервисов»: за ними следят и тестировщики.
    if (kind === 'rew') return named || has('finance', 'findir', 'lead', 'tester');
    if (kind === 'hid') return has('finance');
    if (kind === 'ord') return !has('junior', 'tester', 'hr') || has('sales', 'lead', 'findir');
    return true;
  }
}


const list = (id: string, name: string, ...options: [string, string][]) => ({ id, name, type: 'list', required: true, options: options.map(([o, label]) => ({ id: o, label })) });
const role = (key: string, team = 'any') => ({ kind: 'role', roleId: `roles.${key}`, team });
const task = (id: string, who: object, action: string, form: object[] = [], more: object = {}) => ({ id, kind: 'task', who, action, form, due: { n: 1, unit: 'workday' }, late: 'lead', watchers: [], ...more });
const every = { match: 'all', items: [] };
const branch = (id: string, label: string, rule: object | null, ...steps: object[]) => ({ id, label, rule, steps });
const when = (field: string, op: string, value?: unknown) => ({ match: 'all', items: [{ id: `${op}:${field}`, field, op, ...(value === undefined ? {} : { value }) }] });
const def = (d: object): object => ({ start: { kind: 'button' }, form: [], title: '', steps: [] as Step[], teams: null, ...d }) satisfies Partial<ProcessDef> | object;

/** Своё устройство компании одним документом: прокат, проверка сервисом, премии, расписания, дни рождения, перебор строк. */
export const company = (service: string) => ({
  version: 1,
  parts: {
    currencies: { USD: {}, EUR: {}, JPY: {} },
    kinds: { rent: { name: 'Прокат', icon: 'briefcase', color: 'teal', about: '' }, inner: { name: 'Внутреннее', icon: 'file-text', color: 'slate', about: '' } },
    accounts: { kassa: { name: 'Касса', kind: 'cash', currency: 'EUR' }, rezerv: { name: 'Резерв', kind: 'bank', currency: 'USD' }, yaponiya: { name: 'Иены', kind: 'bank', currency: 'JPY' } },
    bases: {
      bikes: { name: 'Велосипеды', icon: 'package', about: '', title: 'bk_name', fields: { bk_name: { name: 'Название', type: 'text', required: true }, bk_status: { name: 'Статус', type: 'list', options: [{ id: 'free', label: 'Свободен' }, { id: 'busy', label: 'В прокате' }, { id: 'broken', label: 'Сломан' }] }, bk_trips: { name: 'Поездок', type: 'number' }, bk_note: { name: 'Заметка', type: 'text' } } },
    },
    processes: {
      rent: {
        name: 'Прокат велосипеда', icon: 'briefcase', kind: 'kinds.rent', published: true,
        def: def({
          start: { kind: 'link' }, title: 'Прокат: {{data.rn_name}}',
          form: [
            { id: 'rn_name', name: 'Имя', type: 'text', required: true }, { id: 'rn_bike', name: 'Велосипед', type: 'link', linkBaseId: 'bases.bikes' },
            { id: 'rn_at', name: 'Когда', type: 'datetime', required: true, slot: { ...newSlot(), by: 'rn_bike', minutes: 120, notice: 0, ahead: 20, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '10:00', to: '18:00' }] } },
          ],
          steps: [
            { id: 'rn_yes', kind: 'approval', who: role('sales'), action: 'подтверждает бронь', form: [], mode: 'one', due: { n: 4, unit: 'hour' }, reject: null, watchers: [] },
            { id: 'rn_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'hour' }, until: 'data.rn_at', filter: every },
            { id: 'rn_busy', kind: 'record', op: 'update', baseId: 'bases.bikes', target: 'ref:data.rn_bike', filter: every, set: [{ fieldId: 'bk_status', value: { value: 'busy' } }, { fieldId: 'bk_trips', op: 'add', value: { value: 1 } }] },
            task('rn_back', role('sales'), 'принимает велосипед', [list('rn_state', 'Состояние', ['good', 'Цел'], ['bad', 'Сломан']), { id: 'rn_paid', name: 'Оплачено', type: 'money', currency: 'EUR', required: true }], { due: { n: 4, unit: 'hour' } }),
            { id: 'rn_free', kind: 'record', op: 'update', baseId: 'bases.bikes', target: 'ref:data.rn_bike', filter: every, set: [{ fieldId: 'bk_status', value: { value: 'free' } }] },
            { id: 'rn_money', kind: 'money', op: 'income', categoryId: 'categories.sales', accountId: 'accounts.kassa', amount: { ref: 'data.rn_paid' }, who: null, comment: 'Прокат {{data.rn_name}}' },
            task('rn_stars', { kind: 'external', label: 'Клиент' }, 'оценивает прокат', [{ id: 'rn_mark', name: 'Оценка', type: 'number', required: true }], { due: { n: 2, unit: 'day' }, late: 'remind' }),
          ],
        }),
      },
      scoring: {
        name: 'Проверка покупателя', icon: 'briefcase', kind: 'kinds.sales', published: true,
        def: def({
          title: 'Проверка: {{data.sc_name}}',
          form: [{ id: 'sc_name', name: 'Кого проверить', type: 'text', required: true }, { id: 'sc_secret', name: 'Номер договора', type: 'text', see: { who: [{ who: 'role:roles.finance', show: 'full' }], rest: 'none' } }],
          steps: [
            { id: 'sc_ask', kind: 'http', method: 'POST', url: `${service}/score`, headers: [], body: '{"no":"{{req.no}}","back":"{{step.sc_answer.url}}"}', secret: null, save: [{ path: 'score', field: { id: 'sc_score', name: 'Балл', type: 'number' } }], onError: 'continue' },
            { id: 'sc_answer', kind: 'answer', accept: [], save: [{ path: 'verdict', field: { id: 'sc_verdict', name: 'Вывод', type: 'text' } }], sign: null, due: { n: 3, unit: 'hour' }, branches: [branch('sc_came', 'Ответ пришёл', null), branch('sc_none', 'Не ответили', null, task('sc_hand', { kind: 'starter' }, 'проверяет сам', [{ id: 'sc_own', name: 'Что решили', type: 'text', required: true }]))] },
            task('sc_fin', role('finance'), 'сверяет договор', [], { late: 'remind' }),
            { id: 'sc_told', kind: 'notify', who: { kind: 'starter' }, text: 'Проверка готова: {{data.sc_name}}' },
          ],
        }),
      },
      strict: {
        name: 'Отправка в реестр', icon: 'briefcase', kind: 'kinds.sales', published: true,
        def: def({
          title: 'Реестр: {{data.st_what}}', form: [{ id: 'st_what', name: 'Что отправить', type: 'text', required: true }],
          steps: [{ id: 'st_send', kind: 'http', method: 'POST', url: `${service}/registry`, headers: [], body: '{"what":"{{data.st_what}}"}', secret: null, save: [], onError: 'stop' }],
        }),
      },
      reward: {
        name: 'Премия', icon: 'briefcase', kind: 'kinds.services', published: true,
        def: def({
          title: 'Премия: {{data.rw_who}}', form: [{ id: 'rw_who', name: 'Кому', type: 'user', required: true }, { id: 'rw_sum', name: 'Сколько', type: 'money', required: true }, { id: 'rw_why', name: 'За что', type: 'text', required: true }],
          steps: [
            { id: 'rw_yes', kind: 'approval', who: role('findir'), action: 'утверждает премию', form: [], mode: 'one', due: { n: 2, unit: 'workday' }, reject: null, watchers: [] },
            { id: 'rw_give', kind: 'money', op: 'accrual', categoryId: null, accountId: null, amount: { ref: 'data.rw_sum' }, who: { kind: 'ref', ref: 'data.rw_who' }, comment: '{{data.rw_why}}' },
          ],
        }),
      },
      nightly: { name: 'Ночная сверка', icon: 'briefcase', kind: 'kinds.inner', published: true, def: def({ start: { kind: 'schedule', every: 'day', day: 1, time: '02:30' }, title: 'Ночная сверка', steps: [{ id: 'ng_sum', kind: 'total', baseId: 'bases.bikes', filter: every, op: 'sum', of: 'bk_trips', field: { id: 'ng_n', name: 'Поездок', type: 'number' } }] }) },
      monthly: { name: 'Итог месяца', icon: 'briefcase', kind: 'kinds.inner', published: true, def: def({ start: { kind: 'schedule', every: 'month', day: 1, time: '23:30', last: true }, title: 'Итог месяца', steps: [{ id: 'mo_t', kind: 'calc', field: { id: 'mo_n', name: 'Число', type: 'number' }, expr: '1 + 1' }] }) },
      weekly: {
        name: 'Перебор аккаунтов', icon: 'briefcase', kind: 'kinds.inner', published: true,
        def: def({ start: { kind: 'schedule', every: 'week', day: 1, time: '08:00' }, title: 'Перебор аккаунтов', steps: [{ id: 'wk_each', kind: 'each', baseId: 'bases.accounts', filter: when('acc_status', 'eq', 'active'), order: 'old', limit: 40, sum: null, branches: [branch('wk_row', 'Строка', null, { id: 'wk_note', kind: 'record', op: 'update', baseId: 'bases.accounts', target: 'step:wk_each', filter: every, set: [{ fieldId: 'acc_note', value: { value: 'проверен' } }] })] }] }),
      },
      birthday: { name: 'День рождения', icon: 'briefcase', kind: 'kinds.inner', published: true, def: def({ start: { kind: 'date', baseId: 'bases.staff', field: 'st_birth', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', yearly: true, filter: every }, title: 'День рождения', steps: [{ id: 'bd_tell', kind: 'notify', who: role('hr'), text: 'Поздравьте: {{row.st_name}}' }] }) },
    },
    gradeLines: { rost: { name: 'Рост продавца', role: 'roles.sales' } },
    grades: { rost_1: { name: 'Новичок', line: 'gradeLines.rost' }, rost_2: { name: 'Опытный', line: 'gradeLines.rost', color: 'blue' }, rost_3: { name: 'Мастер', line: 'gradeLines.rost', color: 'gold' } },
    commissionRules: { za_zakaz: { name: 'За заказ', active: true, processes: ['processes.digital_sale'], who: 'starter', how: 'percent', of: ['row.ord_amount'], rate: 3 }, za_servis: { name: 'За задачу', active: true, processes: ['processes.service_tasks'], who: 'starter', how: 'fixed', rate: 2, currency: 'USD' } },
    webhooks: {},
  } as Record<string, any>,
});

const TEAMS = ['Команда 1', 'Команда 2', 'Команда 3', 'Команда 4'];
/** Роли сорока человек по порядку. */
const STAFF: [roles: string[], count: number][] = [[['lead'], 4], [['tester'], 4], [['sales'], 6], [['sales', 'seller'], 4], [['junior'], 14], [['finance'], 3], [['findir'], 1], [['hr'], 2], [['keeper'], 1], [['tester', 'junior'], 1]];
export const ZONE = 'Europe/Berlin';

export async function build(L: Stand, seed: number): Promise<World> {
  const w = new World(L, seed);
  const { sql } = L;
  // Администратор входит по временному паролю и меняет его.
  const enter = async (login: string, password: string) => {
    const r = await L.send('POST', '/login', { body: { login, password } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.cookies.find((c) => c.startsWith('crm_session='))!.split(';')[0];
  };
  const [{ id: adminId }] = await sql<{ id: string }[]>`select id from users where login = 'admin'`;
  const given = L.firstPassword();
  const admin: Person = { id: adminId, login: 'admin', name: 'Администратор', password: 'хозяин-компании-91', cookie: await enter('admin', given), roles: new Set(['admin']), team: null, works: true, moving: false };
  w.admin = admin;
  w.people.push(admin);
  await w.ok(admin, 'POST', '/me/password', { current: given, next: admin.password });
  const A = (method: string, url: string, body?: unknown) => w.ok(admin, method, url, body);

  await A('PUT', '/settings', { workdays: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: ['2027-12-24', '2028-01-01', '2028-01-03'], timezone: ZONE } });
  await A('PUT', '/finance/main', { currency: 'USD' });
  const install = async (body: object) => {
    const plan = await A('POST', '/config/plan', body);
    // Премия «За задачу» здесь нарочно стоит поверх оплаты в самом процессе: о двойных деньгах система предупреждает верно.
    const odd = plan.warnings.filter((x: { kind: string; text: string }) => ['note', 'loss'].includes(x.kind) && !/получит их дважды/.test(x.text));
    assert.deepEqual([plan.problems, odd], [[], []]);
    return A('POST', '/config/apply', { ...body, stamp: plan.stamp });
  };
  await install({ templateId: 'stock', publish: true });
  await install({ doc: company(L.outside.url), publish: true });

  const waiting = await sql<{ name: string }[]>`select name from processes where published is null`;
  assert.deepEqual(waiting.map((p) => p.name), [], 'все процессы опубликованы');
  for (const t of ['roles', 'bases', 'processes', 'process_kinds', 'grades'] as const) for (const r of await sql<{ id: string; key: string | null; name: string }[]>`select id, key, name from ${sql(t)}`) w.id[`${t}.${r.key ?? r.name}`] = r.id;
  for (const t of ['teams', 'accounts', 'categories'] as const) for (const r of await sql<{ id: string; name: string }[]>`select id, name from ${sql(t)}`) w.id[`${t}.${r.name}`] = r.id;
  const [{ id: set }] = await sql<{ id: string }[]>`select id from rate_sets where key = 'main'`;
  w.id.rates = set;

  // Курсы даёт сторонний сервис: он же потом ответит ошибкой и мусором.
  let euro = 1.1;
  L.outside.pages.set('/eur', () => ({ price: (euro = Math.round((euro + (w.rnd.next() - 0.5) * 0.02) * 10_000) / 10_000) }));
  L.outside.pages.set('/score', (b) => {
    if (typeof b?.back === 'string' && b.back) w.answers.push(b.back);
    return { score: 7 };
  });
  const source = await A('POST', '/finance/rate-sources', { name: 'Биржа', base: 'EUR', quote: 'USD', url: `${L.outside.url}/eur`, path: 'price', everyMinutes: 60 });
  await A('PATCH', `/finance/rate-sets/${set}`, { sources: [source.id], everyMinutes: 60 });
  await A('PUT', '/finance/rates', { setId: set, code: 'EUR', rate: '1.1' });
  await A('PUT', '/finance/rates', { setId: set, code: 'JPY', rate: '0.0067' });

  const extra = await A('POST', `/bases/${w.id['bases.staff']}/fields`, { name: 'Семейное', type: 'text', personal: true });
  w.id.family = extra.id;
  // Обычные права: продавцы и тимлиды ведут прокат и проверки, тимлиды просят премии.
  for (const r of ['sales', 'lead']) await A('PUT', '/grants', { roleId: w.id[`roles.${r}`], object: 'kind', objectId: w.id['process_kinds.rent'], rights: { start: true, watch: 'all', edit: false } });
  await A('PUT', '/grants', { roleId: w.id['roles.sales'], object: 'base', objectId: w.id['bases.bikes'], rights: { view: 'all', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [], reveal: 'none', limits: {} } });

  // Люди: их заводит администратор, каждый входит по временному паролю и ставит свой.
  let n = 0;
  const plan = STAFF.flatMap(([roles, count]) => Array.from({ length: count }, (_, i) => ({ roles, team: ['finance', 'findir', 'hr', 'keeper'].includes(roles[0]) ? null : TEAMS[i % 4], n: ++n })));
  const people: Person[] = plan.map((x) => ({ id: '', login: `worker${x.n}`, name: `Сотрудник ${x.n} ${x.roles[0]}`, password: `свой-ключ-${x.n}-надолго`, cookie: '', roles: new Set(x.roles), team: x.team, works: true, moving: false }));
  w.people.push(...people);
  const born = ['1992-02-29', '1990-01-01', '1988-10-31', '1995-12-31', '1991-03-26', '1999-11-07'];
  const come = async (p: Person, i: number) => {
    const made = await A('POST', '/users', { name: p.name, login: p.login, roleIds: [...p.roles].map((r) => w.id[`roles.${r}`]), teamId: p.team && w.id[`teams.${p.team}`] });
    p.id = made.id;
    p.cookie = await enter(p.login, made.password);
    await w.ok(p, 'POST', '/me/password', { current: made.password, next: p.password });
    const { id: card } = await A('POST', `/users/${p.id}/card`);
    const { row } = await A('GET', `/rows/${card}`);
    await A('PATCH', `/rows/${card}`, { version: row.version, data: { st_rate: String(900 + i * 37), st_currency: i % 5 ? 'USD' : 'EUR', st_hired: i % 7 ? '2027-06-01' : '2027-11-15', st_birth: born[i] ?? `19${80 + (i % 20)}-07-${String(1 + (i % 28)).padStart(2, '0')}`, [w.id.family]: w.mark('pers', [p]) } });
  };
  for (let i = 0; i < people.length; i += 5) await Promise.all(people.slice(i, i + 5).map((p, k) => come(p, i + k)));
  for (const team of TEAMS) await A('PATCH', `/teams/${w.id[`teams.${team}`]}`, { leadId: people.find((p) => p.roles.has('lead') && p.team === team)!.id });

  // Склад, товары и аккаунты.
  const rows = async (base: string, data: object[]) => {
    const out: string[] = [];
    for (let i = 0; i < data.length; i += 10) out.push(...(await Promise.all(data.slice(i, i + 10).map(async (d) => (await A('POST', `/bases/${w.id[`bases.${base}`]}/rows`, { data: d })).row.id as string))));
    return out;
  };
  const many = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));
  const LANDS = ['de', 'gb', 'pl', 'tr'];
  await Promise.all([
    rows('services', many(12, (i) => ({ srv_name: `Сервис ${i}`, srv_status: i % 4 ? 'ready' : 'testing', srv_country: LANDS[i % 4], srv_reward: '15', srv_currency: 'USD' }))),
    rows('accounts', many(120, (i) => ({ acc_name: `Аккаунт ${i}`, acc_status: 'active', acc_country: LANDS[i % 4], acc_quality: 'high', acc_login: `user${i}@mail.example`, acc_password: w.mark('pass') }))),
    rows('goods', many(90, (i) => ({ good_name: `Ключ ${i}`, good_type: ['key', 'sub', 'card'][i % 3], good_status: 'stock', good_price: '20', good_currency: 'USD', good_content: `${w.mark('pass')}` }))),
    rows('bikes', many(5, (i) => ({ bk_name: `Велосипед ${i + 1}`, bk_status: 'free', bk_trips: 0 }))),
    rows('stock_goods', many(8, (i) => ({ gd_name: `Товар ${i + 1}`, gd_code: `A-${i}`, gd_price: String(5 + i), gd_left: 40, gd_min: 10 }))),
    rows('partners', many(5, (i) => ({ pt_name: `Партнёр ${i + 1}`, pt_status: 'active', pt_details: `Счёт ${i}` }))),
  ]);
  for (const b of ['services', 'accounts', 'goods', 'bikes', 'stock_goods', 'partners', 'staff', 'orders']) w.id[`n.${b}`] = String((await sql`select 1 from rows where base_id = ${w.id[`bases.${b}`]}`).length);
  w.id.rent = String((await A('GET', `/processes/${w.id['processes.rent']}/link`)).link.url).split('/').at(-1)!;
  await A('POST', '/webhooks', { name: 'Сайт', url: `${L.outside.url}/hook`, events: ['request.finished', 'row.created'] });
  // Сайт присылает заказы ключом API и после обрыва повторяет запрос с тем же номером.
  w.id.key = (await A('POST', '/keys', { name: 'Сайт', rights: { ...noRights(), scopes: { bases: { '*': 'write' } } }, rate: 10_000 })).token;
  await w.sync();
  return w;
}
export { TEAMS };
