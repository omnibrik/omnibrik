// Быстрый поиск по всему, что человеку видно. Новый вид находок: registerSearch.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isEmpty, isMasked, parseValue, toHuman, type FieldDef, type RowData } from '@crm/shared/fields';
import { inEvery, mark, tr } from '@crm/shared/i18n';
import { PAGES } from '@crm/shared/menu';
import type { SearchGroup, SearchHit } from '@crm/shared/report';
import { baseGrant, buildsCalculators, calculatorVisible, can, processGrant, type Scope } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, scopeSql, type SessionUser } from '../../core/access.ts';
import type { Db, Fragment, Sql } from '../../db.ts';
import { openBase, titleOf, type Sight } from '../bases/common.ts';
import { takeViews } from '../guard/views.ts';
import { loadDef } from '../engine/defs.ts';
import { seesSql } from '../engine/read.ts';
import { resolveMenu } from './menu.ts';

export interface SearchSource {
  kind: string;
  title: string;
  find: (db: Db, user: SessionUser, words: string[], limit: number) => Promise<SearchHit[]>;
}
const sources: SearchSource[] = [];
export function registerSearch(s: SearchSource): void {
  const old = sources.findIndex((x) => x.kind === s.kind);
  if (old >= 0) sources[old] = s;
  else sources.push(s);
}

const f = (x: unknown) => x as Fragment;
const like = (w: string) => `%${w.replace(/[\\%_]/g, '\\$&')}%`;
const plain = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
const has = (text: string, words: string[]) => words.every((w) => plain(text).includes(plain(w)));
/** Выше то, что начинается с набранного, потом то, где слово с начала, потом остальное. */
const score = (title: string, words: string[]) => {
  const [t, w] = [plain(title), plain(words.join(' '))];
  return t === w ? 0 : t.startsWith(w) ? 1 : t.split(/[\s«"(.,№-]+/).some((x) => x.startsWith(plain(words[0]))) ? 2 : t.includes(w) ? 3 : 4;
};
const ranked = <T extends { title: string }>(list: T[], words: string[], limit: number) => list.map((x, i) => ({ x, i, s: score(x.title, words) })).sort((a, b) => a.s - b.s || a.i - b.i).slice(0, limit).map((r) => r.x);
/** Грубый отбор по указателю: rough_text меняет буквы на латинские, точная проверка идёт следом. Знаки % и _ в искомом обычные буквы. */
const rough = (db: Db, column: Fragment, w: string) => f(db`${column} like '%' || replace(replace(replace(rough_text(${w}), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'`);
const CANDIDATES = 300;
/** Сколько похожих строк проверить точно. Слово, которое есть в каждой второй строке, всё равно придётся уточнить. */
const CHECKED = 2000;
/** Сколько своих строк просмотреть подряд, когда слово слишком частое. */
const OWN = 20_000;

registerSearch({
  kind: 'pages', title: mark('Разделы'),
  async find(db, user, words, limit) {
    const { menu, sections } = await resolveMenu(db, user);
    // Спрятанный в меню раздел найти можно: меню только показывает.
    const all = new Map<string, SearchHit>();
    const put = (h: SearchHit) => void (all.has(h.link) || all.set(h.link, h));
    // Свои разделы системы находятся и по названию на другом языке.
    const named = new Map<string, string>();
    // Процессы ищутся отдельно, вместе с запуском.
    for (const e of menu.flatMap((x) => (x.mine ? [] : (x.items ?? [x])))) if (e.path) put({ id: e.id, title: e.name, about: '', link: e.path, icon: e.icon });
    for (const p of PAGES) if (p.show(user.access)) {
      put({ id: p.id, title: tr(p.name), about: '', link: p.path, icon: p.icon });
      named.set(p.path, inEvery(() => tr(p.name)).join(' '));
    }
    for (const s of sections) put({ id: s.id, title: s.name, about: '', link: `/s/${s.id}`, icon: s.icon });
    for (const c of await db`select id, name, icon from calculators where archived_at is null`) if (calculatorVisible(user.access, c.id) || buildsCalculators(user.access)) put({ id: c.id, title: c.name, about: tr('Калькулятор'), link: `/calculators/${c.id}`, icon: c.icon });
    for (const b of await db`select id, name, icon from bases where archived_at is null`) if (baseGrant(user.access, b.id).view !== 'none') put({ id: b.id, title: b.name, about: tr('База'), link: `/bases/${b.id}`, icon: b.icon });
    return ranked([...all.values()].filter((h) => has(`${h.title} ${named.get(h.link) ?? ''}`, words)), words, limit);
  },
});

const TEXT = ['text', 'long', 'phone', 'email', 'url', 'number'];
registerSearch({
  kind: 'rows', title: mark('Строки баз'),
  async find(db, user, words, limit) {
    const bases = (await db`select id from bases where archived_at is null order by position, name`).filter((b) => baseGrant(user.access, b.id).view !== 'none');
    if (!bases.length) return [];
    const sights = new Map<string, Sight>();
    for (const b of bases) sights.set(b.id, await openBase(db, user, b.id, 'view'));
    const by = Map.groupBy([...sights.values()], (s) => s.grant.view);
    const reach = f(db`(${[...by].map(([scope, list], i) => db`${i ? db` or ` : db``}(r.base_id = any(${list.map((s) => s.base.id)}::uuid[]) and ${scopeSql(db, user.access, scope as Scope)})`)})`);
    // Скрытое ищется по части, только если сотруднику открыты все такие строки. Иначе подходит лишь значение целиком.
    const closed = [...sights.values()].flatMap((s) => (s.open ? [] : s.fields.filter(isMasked)));
    const fields = [...sights.values()].flatMap((s) => s.fields.filter((x) => TEXT.includes(x.type) && !closed.includes(x)).map((x) => x.id));
    const whole = closed.flatMap((x) => {
      const v = parseValue({ ...x, mask: undefined }, words.join(' '));
      return v.ok && !isEmpty(v.value) ? [db`r.data @> ${db.json({ [x.id]: v.value } as never)}`] : [];
    });
    const no = words.length === 1 && /^№?\d{1,12}$/.test(words[0]) ? Number(words[0].replace('№', '')) : null;
    // Указатель помогает от трёх букв. Короче: пришлось бы читать все строки подряд.
    const long = words.filter((w) => [...w].length >= 3);
    if (no === null && !long.length) return [];
    const exact = f(db`${words.map((w, i) => db`${i ? db` and ` : db``}exists (select 1 from jsonb_each_text(r.data) x where x.key = any(${fields}) and x.value ilike ${like(w)})`)}`);
    const some = (where: Fragment) => db`select r.id, r.no, r.base_id, r.data, r.created_at from rows r where r.deleted_at is null and ${reach} and ${where} limit ${CANDIDATES}`;
    const found = no === null ? [] : [...(await some(f(db`r.no = ${no}`)))];
    if (whole.length) found.push(...(await some(f(db`(${whole.map((x, i) => (i ? db` or ${x}` : x))})`))));
    if (long.length) {
      const near = await db<{ id: string }[]>`select r.id from rows r where r.deleted_at is null and r.base_id = any(${[...sights.keys()]}::uuid[])
        and ${long.map((w, i) => db`${i ? db` and ` : db``}${rough(db, f(db`rough_values(r.data)`), JSON.stringify(w).slice(1, -1))}`)} limit ${CHECKED}`;
      found.push(...(await some(f(db`r.id = any(${near.map((r) => r.id)}::uuid[]) and ${exact}`))));
      // Частое слово: среди первых попавшихся строк своих могло и не быть.
      for (const s of near.length === CHECKED ? sights.values() : []) {
        const own = s.fields.filter((x) => TEXT.includes(x.type) && !closed.includes(x));
        if (s.grant.view === 'all' || !own.length) continue;
        const any = (w: string) => db`(${own.map((x, i) => db`${i ? db` or ` : db``}r.data ->> ${x.id} ilike ${like(w)}`)})`;
        found.push(...(await db`select r.id, r.no, r.base_id, r.data, r.created_at from (select * from rows r where r.deleted_at is null and r.base_id = ${s.base.id} and ${scopeSql(db, user.access, s.grant.view)} limit ${OWN}) r where ${words.map((w, i) => db`${i ? db` and ` : db``}${any(w)}`)} limit ${CANDIDATES}`));
      }
    }
    const hits = [...new Map(found.map((r) => [r.id as string, r])).values()].sort((a, b) => b.created_at - a.created_at).map((r): SearchHit => {
      const s = sights.get(r.base_id)!;
      const title = titleOf(s, r as unknown as { no: number; data: RowData });
      const other = has(title, words) ? null : s.fields.find((x) => TEXT.includes(x.type) && words.some((w) => plain(human(x, r.data)).includes(plain(w))));
      return { id: r.id, title, about: tr('{name}, № {no}{value}', { name: s.base.name, no: r.no, value: other ? `. ${other.name}: ${cut(human(other, r.data), words[0])}` : '' }), link: `/bases/${s.base.id}?row=${r.id}`, icon: s.base.icon };
    });
    const best = ranked(hits, words, limit);
    const baseOf = new Map(found.map((r) => [r.id as string, r.base_id as string]));
    const shown = new Set<string>();
    for (const [id, list] of Map.groupBy(best, (h) => baseOf.get(h.id)!)) {
      const s = sights.get(id)!;
      for (const x of (await takeViews(db, user, s.base, s.grant, 'list', list.map((h) => h.id))).ids) shown.add(x);
    }
    return best.filter((h) => shown.has(h.id));
  },
});
const human = (field: FieldDef, data: RowData) => String(toHuman(field, data[field.id], data) ?? '');
/** Кусок длинного текста вокруг найденного. */
const cut = (text: string, w: string) => {
  const at = Math.max(0, plain(text).indexOf(plain(w)) - 25);
  return `${at ? '…' : ''}${text.slice(at, at + 80).replace(/\s+/g, ' ')}${text.length > at + 80 ? '…' : ''}`;
};

registerSearch({
  kind: 'requests', title: mark('Заявки'),
  async find(db, user, words, limit) {
    const no = words.length === 1 && /^№?\d{1,12}$/.test(words[0]) ? Number(words[0].replace('№', '')) : null;
    const long = words.filter((w) => [...w].length >= 3);
    if (no === null && !long.length) return [];
    const exact = f(db`${words.map((w, i) => db`${i ? db` and ` : db``}r.title ilike ${like(w)}`)}`);
    const none = db`select null::uuid where false`;
    // Сначала название, и только у найденных права: проверять права всех заявок было бы дольше самого поиска. Свои ищутся отдельно, чтобы частое слово их не вытеснило.
    const found = await db`with c(id) as materialized (
        (${no === null ? none : db`select r.id from requests r where r.no = ${no}`})
        union (${!long.length ? none : db`select r.id from requests r where ${long.map((w, i) => db`${i ? db` and ` : db``}${rough(db, f(db`rough_text(r.title)`), w)}`)} and ${exact} limit ${CHECKED / 2}`})
        union (${!long.length ? none : db`select r.id from (select * from requests where starter_id = ${user.id} order by created_at desc limit ${CHECKED}) r where ${exact} limit ${CANDIDATES}`}))
      select r.id, r.no, r.title, r.created_at, p.name, p.icon from requests r join processes p on p.id = r.process_id where r.id in (select c.id from c) and ${(await seesSql(db, user)).where} order by r.created_at desc limit ${CANDIDATES}`;
    return ranked(found.map((r): SearchHit & { no: number } => ({ id: r.id, no: r.no, title: tr('№ {no}. {title}', { no: r.no, title: r.title || r.name }), about: r.name, link: `/requests/${r.id}`, icon: r.icon })).sort((a, b) => Number(b.no === no) - Number(a.no === no)), words, limit);
  },
});

registerSearch({
  kind: 'people', title: mark('Сотрудники'),
  async find(db, user, words, limit) {
    // Карточку человека открывает только раздел «Сотрудники».
    if (!(['users', 'teams', 'roles'] as const).some((c) => can(user.access, c))) return [];
    const list = await db`select u.id, u.name, t.name as team from users u left join teams t on t.id = u.team_id where u.status <> 'dismissed' and ${words.map((w, i) => db`${i ? db` and ` : db``}(u.name ilike ${like(w)} or u.login ilike ${like(w)})`)} order by u.name limit 100`;
    return ranked(list.map((u) => ({ id: u.id, title: u.name, about: u.team ?? tr('Без команды'), link: `/people?user=${u.id}`, icon: 'user' })), words, limit);
  },
});

registerSearch({
  kind: 'processes', title: mark('Процессы'),
  async find(db, user, words, limit) {
    const out: SearchHit[] = [];
    for (const p of await db`select id, name, icon, kind_id, published from processes where archived_at is null and not is_block order by name`) {
      const g = processGrant(user.access, p.id, p.kind_id);
      if (!has(p.name, words) || !(g.watch !== 'none' || g.start || g.edit)) continue;
      const starts = g.start && p.published && (await loadDef(db, p.id, p.published)).start.kind === 'button';
      if (starts) out.push({ id: `${p.id}:start`, title: p.name, about: tr('Запустить процесс'), link: '', icon: p.icon, start: p.id });
      if (p.published) out.push({ id: p.id, title: p.name, about: tr('Заявки процесса'), link: `/requests?process=${p.id}`, icon: p.icon });
      else if (g.edit) out.push({ id: p.id, title: p.name, about: tr('Черновик процесса'), link: `/processes/${p.id}`, icon: p.icon });
    }
    return ranked(out, words, limit);
  },
});

export default async function search(app: FastifyInstance) {
  const sql: Sql = app.sql;
  app.get('/search', async (req): Promise<SearchGroup[]> => {
    const u = me(req);
    const { q } = read(z.object({ q: z.string().trim().max(200).default('') }), req.query);
    // Номер ищут так, как он написан на экране: «№ 2», «#2». Иначе знак считался бы отдельным словом.
    const words = [...new Set(q.replace(/(^|\s)[№#]\s*(\d+)\.?(?=\s|$)/g, '$1$2').split(/\s+/).filter(Boolean))].slice(0, 5);
    if (!words.length) return [];
    const list = await Promise.all(sources.map(async (s): Promise<SearchGroup> => ({ kind: s.kind, title: tr(s.title), items: await s.find(sql, u, words, 6) })));
    return list.filter((g) => g.items.length);
  });
}
