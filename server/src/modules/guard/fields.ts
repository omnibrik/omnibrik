// «Новые поля»: какое правило предложить автору процесса для пароля, карты, телефона. И то, что таблице «Кто что видит» нужно знать о людях, отчётах и кабинете клиента.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { pays, payTrace, type CommissionDef, type PayWorld } from '@crm/shared/motivation';
import type { Show as PortalShow } from '@crm/shared/portal';
import type { ProcessDef } from '@crm/shared/process';
import { processGrant, type BaseGrant } from '@crm/shared/rights';
import { dangerOfFields, DELICATE, DELICATE_IDS, LATER, NEW_SHOW, usualNewFields, type Later, type NewFields, type NewShow } from '@crm/shared/sight';
import type { SightWorld } from '@crm/shared/sight-check';
import { can } from '@crm/shared/rights';
import { me, need, type SessionUser } from '../../core/access.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { firstChannels } from '../../core/channels.ts';
import { read } from '../../core/read.ts';
import { config } from '../../config.ts';
import type { Db } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { sendersFor } from '../mail/boxes.ts';
import { shutToAuthor } from '../processes/shut.ts';

coverRoutes([{ part: 'newFields' }, 'PUT /guard/fields']);

const D = usualNewFields();
const TITLE = mark('Новые поля: пароли, реквизиты и личные данные');
const words = z.array(z.string().trim().min(2, 'Слово короче двух букв').max(60)).max(100).transform((x) => [...new Set(x)]);
const SHOWN: Record<NewShow, string> = { dots: mark('закрыть точками сразу'), full: mark('оставить целиком'), ask: mark('предложить автору процесса') };
const kind = (id: (typeof DELICATE_IDS)[number]) => z.object({
  show: z.enum(Object.keys(NEW_SHOW) as [NewShow, ...NewShow[]]).default(D.kinds[id].show).describe(later(() => `${tr(DELICATE[id].name)}. ${Object.entries(SHOWN).map(([k, x]) => `${k}: ${tr(x)}`).join(', ')}`)),
  words: words.default(D.kinds[id].words).describe('По каким словам узнать такое поле. Слово ищется в названии поля'),
}).default(D.kinds[id]).describe(DELICATE[id].name);
export const newFieldsSchema = z.object({
  kinds: z.object({ secret: kind('secret'), requisite: kind('requisite'), phone: kind('phone'), email: kind('email'), personal: kind('personal') }).default(D.kinds).describe('Что делать с новым полем, похожим на важное. Поля, которые уже есть, это не меняет'),
  later: z.object({
    do: z.enum(Object.keys(LATER) as [Later['do'], ...Later['do'][]]).default(D.later.do).describe('После закрытия заявки. keep: хранить, dots: закрыть точками, erase: стереть насовсем. Предлагается вместе с правилом, автор процесса может выбрать своё'),
    days: z.number().int().min(0).max(3650).default(D.later.days).describe('Через сколько дней. Считается от закрытия заявки'),
  }).default(D.later).describe('Срок хранения'),
  crowd: z.number().int().min(1).max(10_000).default(D.crowd).describe('Сколько человек это много. Если пароль или реквизиты целиком увидят больше людей, автор процесса получит предупреждение'),
});

export async function loadNewFields(db: Db): Promise<NewFields> {
  const [s] = await db<{ value: unknown }[]>`select value from settings where key = 'new_fields'`;
  const r = newFieldsSchema.safeParse(s?.value ?? {});
  return r.success ? (r.data as NewFields) : usualNewFields();
}

/** Где ещё берут значения этого процесса: после стирания там будет пусто. */
async function usesOf(db: Db, processId: string, fieldIds: string[]): Promise<Record<string, string[]>> {
  if (!fieldIds.length) return {};
  const like = `%${processId}%`;
  const list = await db<{ what: string; name: string; text: string }[]>`
    select 'report' as what, r.name, to_jsonb(r)::text as text from reports r where r.archived_at is null and to_jsonb(r)::text like ${like}
    union all select 'paper', p.name, v.def::text from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.archived_at is null and v.def::text like ${like}
    union all select 'commission', c.name, v.def::text from commission_rules c join commission_rule_versions v on v.rule_id = c.id and v.version = c.version where c.archived_at is null and v.def::text like ${like}
    union all select 'growth', '', x.items::text from promotion_rules x where x.items::text like ${like}`;
  const say: Record<string, (name: string) => string> = { report: (name) => tr('отчёт «{name}»', { name }), paper: (name) => tr('документ «{name}»', { name }), commission: (name) => tr('комиссия «{name}»', { name }), growth: () => tr('условия повышения') };
  const has = (text: string, id: string) => new RegExp(`data\\.${id.replace(/[^\w-]/g, '')}(?![\\w-])`).test(text);
  return Object.fromEntries(fieldIds.flatMap((id) => { const found = [...new Set(list.filter((x) => has(x.text, id)).map((x) => say[x.what](x.name)))]; return found.length ? [[id, found]] : []; }));
}
/** Включённые правила комиссий и процессы, за которые они платят или которые начисляют сами. */
async function payWorld(db: Db, processId: string | undefined): Promise<PayWorld | undefined> {
  const rules = await db<{ name: string; def: CommissionDef }[]>`select r.name, v.def from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version where r.active and r.archived_at is null order by r.position, r.created_at`;
  if (!rules.length) return undefined;
  const list = rules.map(({ name, def }) => ({ name, processes: def.processes, kinds: def.kinds }));
  const all = await db<{ id: string; name: string; kind_id: string; def: ProcessDef | null }[]>`select p.id, p.name, p.kind_id, v.def from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null`;
  const others = all.flatMap((p) => (p.def && p.id !== processId ? [payTrace({ id: p.id, name: p.name, kindId: p.kind_id, def: p.def })] : []));
  return { kindId: all.find((p) => p.id === processId)?.kind_id ?? null, rules: list, others: others.filter((p) => p.accrues || list.some((r) => pays(r, p))) };
}
/** Какие роли читают какую базу и что в ней от них скрыто. */
async function readers(db: Db): Promise<NonNullable<SightWorld['roles']>> {
  const list = await db<{ id: string; personal: boolean; bases: Record<string, BaseGrant> }[]>`select r.id, coalesce(bool_or(g.object = 'cap' and g.object_id = 'personal'), false) as personal, coalesce(jsonb_object_agg(g.object_id, g.rights) filter (where g.object = 'base'), '{}') as bases
    from roles r left join grants g on g.role_id = r.id where not r.is_admin group by r.id`;
  const bases = await db<{ id: string }[]>`select id from bases where archived_at is null`;
  return list.map((r) => ({ id: r.id, personal: r.personal, bases: Object.fromEntries(bases.flatMap(({ id }) => { const g = r.bases[id] ?? r.bases['*']; return g && g.view !== 'none' ? [[id, g.hidden]] : []; })) }));
}
/** Всё, что проверка видимости знает о системе. */
export async function sightWorld(db: Db, processId: string | undefined, fieldIds: string[]): Promise<SightWorld> {
  const people = await db<{ id: string; roleIds: string[] }[]>`select u.id, array_agg(x.role_id::text) as "roleIds" from users u join user_roles x on x.user_id = u.id join roles r on r.id = x.role_id where u.status = 'active' and u.kind = 'person' group by u.id having not bool_or(r.is_admin)`;
  const [portal] = await db<{ value: { processes?: { id: string; fields: { id: string; show?: PortalShow }[] }[] } }[]>`select value from settings where key = 'portal'`;
  // Кабинет могли ещё не включить, но что в нём увидит клиент, уже решено.
  const own = portal?.value.processes?.find((p) => p.id === processId);
  const pay = await payWorld(db, processId);
  return {
    ...(pay ? { pay } : {}), rules: await loadNewFields(db), people: [...people], roles: await readers(db), uses: processId ? await usesOf(db, processId, fieldIds) : {},
    client: own ? Object.fromEntries(own.fields.map((f) => [f.id, f.show ?? 'same'])) : null,
  };
}

export default async function newFields(app: FastifyInstance) {
  const { sql } = app;

  app.get('/guard/fields', async (req): Promise<NewFields> => {
    me(req);
    return loadNewFields(sql);
  });
  app.put('/guard/fields', async (req) => {
    const u = need(req, 'settings');
    const next = read(newFieldsSchema, req.body) as NewFields;
    const before = await loadNewFields(sql);
    if (dangerOfFields(next) && dangerOfFields(next) !== dangerOfFields(before)) needFresh(req);
    if (same(before, next)) return { ok: true };
    await sql.begin(async (tx) => {
      await tx`insert into settings (key, value) values ('new_fields', ${tx.json(next as never)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr(TITLE), data: { before, after: next } });
    });
    return { ok: true };
  });

  /** Для вкладки «Кто что видит»: видит её тот, кто меняет процесс. */
  app.get('/processes/:id/sight', async (req): Promise<SightWorld> => {
    const u: SessionUser = me(req);
    const { id } = read(z.object({ id: z.guid() }), req.params);
    const { fields } = read(z.object({ fields: z.string().max(20_000).default('') }), req.query);
    const [p] = await sql<{ kind_id: string; created_by: string | null }[]>`select kind_id, created_by from processes where id = ${id}`;
    if (!p) throw missing('Такого процесса нет');
    if (!(can(u.access, 'processes') || processGrant(u.access, id, p.kind_id).edit || p.created_by === u.id)) throw forbidden('Менять этот процесс вам нельзя');
    return { ...(await sightWorld(sql, id, fields.split(',').filter((x) => /^[\w-]+$/.test(x)))), ...(await shutToAuthor(sql, u.id)), sends: { mail: config.sandbox || (await sendersFor(sql, u.access)).length > 0, talk: config.sandbox || (await firstChannels(sql, { robot: true, plain: true })).length > 0 } };
  });
}

registerConfigPart<NewFields>({
  tables: ['settings'], key: 'newFields', title: TITLE, single: true, cap: 'settings', watch: ['/guard/fields'], rights: true,
  about: mark('Какое правило «кому видно» получает новое поле процесса, если по названию оно похоже на пароль, реквизиты, телефон или личные данные. Правила полей, которые уже есть, записаны в самих процессах'),
  schema: newFieldsSchema as unknown as z.ZodType<NewFields>,
  human: (before: NewFields | undefined, after: NewFields | undefined) => (after && dangerOfFields(after) !== (before ? dangerOfFields(before) : null) ? dangerOfFields(after) : null),
  read: ({ db }) => loadNewFields(db),
  diff({ before: a, after: b, name }) {
    const spoken = (n: NewFields['kinds'][keyof NewFields['kinds']]) => ({ show: tr(SHOWN[n.show]), words: n.words });
    const { kinds, later, crowd } = newFieldsSchema.shape;
    const lines = [
      ...DELICATE_IDS.flatMap((id) => describeProps(kinds.unwrap().shape[id].unwrap().shape as never, spoken(a.kinds[id]) as never, spoken(b.kinds[id]) as never, name)),
      ...describeProps(later.unwrap().shape as never, { ...a.later, do: tr(LATER[a.later.do]) } as never, { ...b.later, do: tr(LATER[b.later.do]) } as never, name), ...describeProps({ crowd } as never, a as never, b as never, name),
    ];
    return lines.length ? [{ part: 'newFields', path: 'newFields', kind: 'change', title: tr(TITLE), lines }] : [];
  },
  async apply(ctx) {
    if (same(ctx.before, ctx.after)) return;
    const danger = dangerOfFields(ctx.after);
    if (danger && danger !== dangerOfFields(ctx.before)) ctx.warn('rights', danger, 'newFields');
    await ctx.call('PUT', '/guard/fields', ctx.after);
  },
});
