// Роли и их права. Права идут отдельным разделом: они ссылаются на базы и процессы, а процессы на роли.
import { z } from 'zod';
import { same, type Change, type Obj } from '@crm/shared/config/doc';
import { COLORS } from '@crm/shared/directory';
import { later, live, mark, tr } from '@crm/shared/i18n';
import { CAP_IDS, CAPS, LEAD_DEFAULT, LEAD_IDS, LEAD_RIGHTS, SCOPES, VIEW_KINDS, type Cap, type LeadRight, type Scope } from '@crm/shared/rights';
import { bad } from '../../../core/errors.ts';
import { collection, diffItems, items } from '../describe.ts';
import { tellSeen } from '../lead.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../registry.ts';

const role = z.object({
  name: z.string().trim().min(1).max(60).describe('Название'),
  color: z.enum(COLORS).default('slate').describe('Цвет'),
  about: z.string().trim().max(500).default('').describe('Описание'),
  admin: z.boolean().default(false).describe('Администратор. Полный доступ; такая роль в системе одна, создать её документом нельзя'),
  hireable: z.boolean().default(false).describe('Можно выдавать при приёме. Роль сможет выдать и тот, чьи права уже; ставит только администратор'),
  watermark: z.boolean().default(false).describe('Водяной знак. Имя сотрудника и время едва заметно поверх страниц баз: видно, кто снял экран'),
});
registerConfigPart(
  collection<z.infer<typeof role>>({
    tables: ['roles'], key: 'roles', title: mark('Роли'), one: mark('Роль'), cap: 'roles', watch: ['/roles'], rights: true, keyTable: 'roles',
    about: mark('Названия и цвета ролей. Что роли можно, описывает раздел rights.'),
    item: role,
    objects: async (db) => (await db`select id, key, name from roles order by position, name`).map((r) => ({ id: r.id, key: r.key, name: r.name })),
    read: async ({ db }) => new Map((await db`select id, name, color, about, is_admin, hireable, watermark from roles`).map((r) => [r.id, { name: r.name, color: r.color, about: r.about, admin: r.is_admin, hireable: r.hireable, watermark: r.watermark }])),
    async create(ctx, r) {
      if (r.admin) throw bad(tr('Роль «{name}»: роль администратора создать документом нельзя', { name: r.name }));
      const { id } = await ctx.call('POST', '/roles', { name: r.name, color: r.color, about: r.about });
      if (r.hireable || r.watermark) await ctx.call('PATCH', `/roles/${id}`, { ...(r.hireable ? { hireable: true } : {}), ...(r.watermark ? { watermark: true } : {}) });
      return id;
    },
    async update(ctx, id, r, key) {
      const old = ctx.before[key];
      if (old.admin !== r.admin) throw bad(tr('Роль «{name}»: сделать роль администраторской или обычной нельзя', { name: old.name }));
      await ctx.call('PATCH', `/roles/${id}`, { name: r.name, color: r.color, about: r.about, ...(old.hireable === r.hireable ? {} : { hireable: r.hireable }), ...(old.watermark === r.watermark ? {} : { watermark: r.watermark }) });
    },
    archive: (ctx, id) => ctx.call('POST', `/roles/${id}/delete`, {}),
    order: (ctx, ids) => ctx.call('PUT', '/roles/order', { ids }),
    irreversible: (a, b) => (a && !b ? tr('Роль «{name}» была удалена насовсем: она создастся заново вместе с правами, но людей к ней нужно вернуть вручную', { name: a.name }) : null),
    added: (r) => (r.about ? [r.about] : []),
  }),
);

// ——— Права ———

const scope = z.enum(['none', 'own', 'team', 'all']);
const amount = z.number().int().min(1).max(1_000_000).nullable().default(null);
const span = z.object({ hour: amount.describe('За час'), day: amount.describe('За день') }).nullable();
const base = z.object({
  view: scope.default('none').describe('Какие строки видит. none: никакие, own: свои, team: своей команды, all: все'),
  create: z.boolean().default(false).describe('Добавлять строки'),
  edit: scope.default('none').describe('Какие строки меняет'),
  remove: scope.default('none').describe('Какие строки удаляет'),
  import: z.boolean().default(false).describe('Загружать из файла'),
  export: z.boolean().default(false).describe('Выгружать в файл'),
  hidden: z.array(z.string()).default([]).describe('Скрытые поля. Ключи полей этой базы'),
  readonly: z.array(z.string()).default([]).describe('Поля только для чтения. Ключи полей этой базы'),
  reveal: scope.default('none').describe('Открывать скрытое. В чьих строках можно раскрыть секрет или скрытую часть телефона, почты и текста: none ни в чьих, own в своих, team своей команды, all во всех. Каждое открытие пишется в журнал'),
  limits: z.object({ list: span, card: span, reveal: span }).partial().default({}).describe('Предел просмотров на одного сотрудника. list: строк в списках, card: карточек, reveal: скрытых значений; hour за час, day за день; null или нет значения: без предела'),
});
const process = z.object({
  start: z.boolean().default(false).describe('Запускать'),
  watch: scope.default('none').describe('Чьи заявки видит'),
  edit: z.boolean().default(false).describe('Менять процесс'),
});
const view = z.object({ view: z.boolean().default(false).describe('Открывать') });
const by = <T extends z.ZodType>(item: T, about: string) => z.record(z.string().regex(/^(\*|[a-z][a-z0-9_]*)$/), item).default({}).describe(about);
const lead = z.object(Object.fromEntries(LEAD_IDS.map((id) => [id, z.boolean().optional().describe(later(() => `${LEAD_RIGHTS[id]}. ${LEAD_DEFAULT[id] ? tr('Обычно включено') : tr('Обычно выключено')}`))])) as Record<LeadRight, z.ZodOptional<z.ZodBoolean>>);
const rights = z.object({
  caps: z.array(z.enum(CAP_IDS as [Cap, ...Cap[]])).default([]).describe(later(() => tr('Общие права. {list}', { list: CAP_IDS.map((c) => `${c}: ${CAPS[c].toLowerCase()}`).join('; ') }))),
  bases: by(base, mark('Права на базы. Ключ это ключ базы; * это правило для всех остальных баз')),
  kinds: by(process, mark('Права на виды процессов. Действуют на все процессы вида; * это правило для остальных видов')),
  processes: by(process, mark('Права на отдельные процессы. Важнее прав на вид')),
  sections: by(view, mark('Права на разделы меню')),
  reports: by(view, mark('Права на отчёты')),
  calculators: by(view, mark('Права на калькуляторы')),
  inbox: scope.default('none').describe('Входящие. Чья переписка с клиентами открыта: none ничья, own своя и та, которую ещё никто не взял, team своей команды, all вся'),
  companies: z.array(z.string()).nullable().default(null).describe('Финансы каких своих компаний открыты. Список адресов, например companies.main; null: всех. Сами права на финансы дают caps, а здесь они ограничиваются'),
  lead: lead.default({}).describe('Права руководителя. Что эта роль открывает тому, кто руководит командой, о людях его команд: true разрешает, false запрещает, чего здесь нет, действует как обычно. Кто никем не руководит, тому эти отметки ничего не дают'),
});
type Rights = z.infer<typeof rights>;

/** Где в документе лежат права на объекты и как эти объекты называет таблица grants. Новый вид объектов добавляется строкой здесь. */
const GROUPS = [
  { key: 'bases', object: 'base' },
  { key: 'kinds', object: 'kind' },
  { key: 'processes', object: 'process' },
  { key: 'sections', object: 'section' },
  { key: 'reports', object: 'report' },
  { key: 'calculators', object: 'calculator' },
] as const;
type Group = (typeof GROUPS)[number]['key'];

const scopeText: Record<Scope, string> = live({ none: 'никакие', own: 'свои', team: 'своей команды', all: 'все' });
const RANK = Object.keys(SCOPES);
const wider = (a: Scope, b: Scope) => RANK.indexOf(b) > RANK.indexOf(a);

/** Построчно: что роль сможет и чего лишится. more: только расширения. */
function rightsLines(a: Rights, b: Rights, name: (ref: string) => string, field: (base: string, key: string) => string, more = false): string[] {
  const out: string[] = [];
  const less = (text: string) => void (more || out.push(text));
  for (const c of b.caps) if (!a.caps.includes(c)) out.push(tr('Получит право «{CAPS}»', { CAPS: CAPS[c] }));
  for (const c of a.caps) if (!b.caps.includes(c)) less(tr('Лишится права «{CAPS}»', { CAPS: CAPS[c] }));
  if (a.inbox !== b.inbox) {
    const line = b.inbox === 'none' ? tr('Больше не сможет отвечать клиентам во «Входящих»') : tr('Сможет отвечать клиентам во «Входящих»: {scopeText}', { scopeText: scopeText[b.inbox] });
    if (wider(a.inbox, b.inbox)) out.push(line);
    else less(line);
  }
  if (!same(a.companies, b.companies)) {
    const line = b.companies ? tr('Увидит финансы только этих компаний: {list}', { list: b.companies.map(name).join(', ') || tr('никаких') }) : tr('Увидит финансы всех компаний');
    if (a.companies && (!b.companies || b.companies.some((c) => !a.companies!.includes(c)))) out.push(line);
    else less(line);
  }
  for (const id of LEAD_IDS) {
    const [was, now] = [a.lead[id] ?? LEAD_DEFAULT[id], b.lead[id] ?? LEAD_DEFAULT[id]];
    if (now && !was) out.push(tr('Руководителю команды включено «{what}»', { what: LEAD_RIGHTS[id] }));
    if (was && !now) less(tr('Руководителю команды выключено «{what}»', { what: LEAD_RIGHTS[id] }));
  }
  for (const group of GROUPS.map((g) => g.key)) {
    for (const key of new Set([...Object.keys(a[group]), ...Object.keys(b[group])])) {
      const all = key === '*';
      const what = all ? '' : name(`${group}.${key}`);
      const can = (was: boolean, now: boolean, text: string) => (now && !was ? out.push(tr('Сможет {text}', { text })) : was && !now && less(tr('Больше не сможет {text}', { text })));
      const area = (was: Scope, now: Scope, text: string) => {
        if (was === now) return;
        const line = now === 'none' ? tr('Больше не сможет {text}', { text }) : tr('Сможет {text}: {scopeText}{value}', { text, scopeText: scopeText[now], value: was === 'none' ? '' : tr(' (сейчас {scopeText})', { scopeText: scopeText[was] }) });
        if (wider(was, now)) out.push(line);
        else less(line);
      };
      if (group === 'bases') {
        const [x, y] = [base.parse(a.bases[key] ?? {}), base.parse(b.bases[key] ?? {})];
        const where = all ? tr('всех баз, для которых нет своих прав') : tr('базы {what}', { what });
        const to = all ? tr('во все базы, для которых нет своих прав') : tr('в базу {what}', { what });
        area(x.view, y.view, tr('видеть строки {where}', { where }));
        can(x.create, y.create, tr('добавлять строки {to}', { to }));
        area(x.edit, y.edit, tr('менять строки {where}', { where }));
        area(x.remove, y.remove, tr('удалять строки {where}', { where }));
        can(x.import, y.import, tr('загружать файлы {to}', { to }));
        can(x.export, y.export, tr('выгружать строки {where}', { where }));
        area(x.reveal, y.reveal, tr('открывать скрытое в строках {where}', { where }));
        if (!same(x.limits, y.limits)) {
          const says = (l: typeof x.limits) => (['list', 'card', 'reveal'] as const).flatMap((k) => (['hour', 'day'] as const).flatMap((s) => (l[k]?.[s] ? [`${VIEW_KINDS[k].toLowerCase()} ${l[k]![s]} ${s === 'hour' ? tr('в час') : tr('в день')}`] : []))).join(', ');
          const looser = (['list', 'card', 'reveal'] as const).some((k) => (['hour', 'day'] as const).some((s) => (y.limits[k]?.[s] ?? Infinity) > (x.limits[k]?.[s] ?? Infinity)));
          const line = tr('Предел просмотров {where}: {limits}', { where, limits: says(y.limits) || tr('без предела') });
          if (looser) out.push(line);
          else less(line);
        }
        // Скрыли поле у того, кто базу и так не видел: сказать не о чем.
        if (x.view !== 'none' || y.view !== 'none') {
          for (const f of x.hidden) if (!y.hidden.includes(f)) out.push(tr('Увидит поле {key} базы {what}', { key: field(key, f), what }));
          for (const f of y.hidden) if (!x.hidden.includes(f)) less(tr('Не увидит поле {key} базы {what}', { key: field(key, f), what }));
          for (const f of x.readonly) if (!y.readonly.includes(f)) out.push(tr('Сможет менять поле {key} базы {what}', { key: field(key, f), what }));
          for (const f of y.readonly) if (!x.readonly.includes(f)) less(tr('Поле {key} базы {what} станет только для чтения', { key: field(key, f), what }));
        }
      } else if (group === 'kinds' || group === 'processes') {
        const [x, y] = [process.parse(a[group][key] ?? {}), process.parse(b[group][key] ?? {})];
        const where = group === 'processes' ? tr('процесс {what}', { what }) : all ? tr('процессы всех остальных видов') : tr('процессы вида {what}', { what });
        const of = group === 'processes' ? tr('процесса {what}', { what }) : all ? tr('процессов всех остальных видов') : tr('процессов вида {what}', { what });
        can(x.start, y.start, tr('запускать {where}', { where }));
        area(x.watch, y.watch, tr('видеть заявки {of}', { of }));
        can(x.edit, y.edit, tr('менять {where}', { where }));
      } else {
        const [x, y] = [view.parse(a[group][key] ?? {}), view.parse(b[group][key] ?? {})];
        const [kind, many] = { sections: [tr('раздел'), tr('разделы')], reports: [tr('отчёт'), tr('отчёты')], calculators: [tr('калькулятор'), tr('калькуляторы')] }[group];
        can(x.view, y.view, tr('открывать {value}', { value: all ? tr('все остальные {many}', { many }) : `${kind} ${what}` }));
      }
    }
  }
  return out;
}
const NONE = rights.parse({});

/** Поля называем по той базе, какая есть сейчас: названия новых полей видны в разделе баз. */
const fieldName = (ctx: ApplyContext | null) => (b: string, key: string) => {
  const id = ctx?.names.byKey('bases', b)?.id;
  return tr('«{id}»', { id: (id && ctx?.names.byKey(`bases/${id}/fields`, key)?.name) || key });
};

registerConfigPart<Record<string, Rights>>({
  tables: ['grants'], key: 'rights', title: mark('Права ролей'), cap: 'roles', rights: true, needs: ['roles', 'bases', 'kinds', 'processes', 'sections', 'reports', 'calculators', 'companies'], watch: ['/grants', '/roles'],
  removable: [...GROUPS.map((g) => `*.${g.key}.*`), '*.lead.*'],
  about: mark('Что разрешено каждой роли. Ключ это ключ роли. Права одного человека складываются из прав всех его ролей. У администратора полный доступ, в этот раздел он не входит. Чтобы убрать права на объект, укажите в remove адрес вида rights.sales.bases.orders, а чтобы вернуть отметку руководителя к обычной, rights.sales.lead.rates.'),
  schema: items(rights) as unknown as z.ZodType<Record<string, Rights>>,
  links: (key, r: Rights) => [`roles.${key}`, ...GROUPS.flatMap((g) => Object.keys(r[g.key]).filter((k) => k !== '*').map((k) => `${g.key}.${k}`))],
  async read(ctx: ReadContext) {
    const roles = await ctx.db`select id from roles where not is_admin order by position, name`;
    const grants = await ctx.db<{ role_id: string; object: string; object_id: string; rights: any }[]>`select role_id, object, object_id, rights from grants`;
    const out: Record<string, Rights> = {};
    for (const r of roles) {
      const key = ctx.names.key('roles', r.id);
      if (!key) continue;
      const mine = grants.filter((g) => g.role_id === r.id);
      const only: string[] | undefined = mine.find((g) => g.object === 'companies')?.rights.only;
      const item: any = { caps: CAP_IDS.filter((c) => mine.some((g) => g.object === 'cap' && g.object_id === c)), inbox: mine.find((g) => g.object === 'inbox')?.rights.scope ?? 'none', companies: only ? only.map((id) => ctx.ref('companies', id)).filter((x) => x !== null).sort() : null, lead: mine.find((g) => g.object === 'lead')?.rights ?? {} };
      for (const g of GROUPS) {
        const order = ['*', ...ctx.names.live(g.key).map((x) => x.key)];
        const list = mine.filter((x) => x.object === g.object).flatMap((x): [string, any][] => {
          // Права, сохранённые до появления новых настроек, дополняются значениями по умолчанию.
          if (x.object_id === '*') return [['*', g.key === 'bases' ? base.parse(x.rights) : x.rights]];
          const known = ctx.ref(g.key, x.object_id);
          if (!known) return [];
          const fields = (ids: string[] = []) => ids.map((id) => ctx.names.key(`bases/${x.object_id}/fields`, id)).filter((k) => k !== null).sort();
          return [[known.slice(g.key.length + 1), g.key === 'bases' ? base.parse({ ...x.rights, hidden: fields(x.rights.hidden), readonly: fields(x.rights.readonly) }) : x.rights]];
        });
        item[g.key] = Object.fromEntries(list.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])));
      }
      out[key] = item;
    }
    return out;
  },
  diff({ before, after, name }) {
    const field = (_: string, key: string) => tr('«{key}»', { key });
    return diffItems<Rights & Obj>('rights', before, after, (_, key) => tr('Права роли {value}', { value: name(`roles.${key}`) }), (r) => rightsLines(NONE, r, name, field), (a, b) => rightsLines(a, b, name, field))
      // Роль без единого права описывать нечем.
      .filter((c: Change) => c.kind !== 'add' || c.lines.length);
  },
  async apply(ctx) {
    const field = fieldName(ctx);
    for (const key of ctx.changed) {
      const next = ctx.after[key];
      const old = ctx.before[key] ?? NONE;
      if (!next || same(old, next)) continue;
      const roleId = ctx.id(`roles.${key}`);
      const put = (object: string, objectId: string, value: unknown) => ctx.call('PUT', '/grants', { roleId, object, objectId, rights: value });
      for (const c of old.caps) if (!next.caps.includes(c)) await put('cap', c, null);
      // Раньше новых прав: право на деньги не должно ни на миг открыть лишнюю компанию.
      if (!same(old.companies, next.companies)) await put('companies', '*', next.companies && { only: next.companies.map((x) => ctx.id(x)) });
      for (const c of next.caps) if (!old.caps.includes(c)) await put('cap', c, true);
      if (old.inbox !== next.inbox) await put('inbox', '*', next.inbox === 'none' ? null : { scope: next.inbox });
      if (!same(old.lead, next.lead)) await put('lead', '*', Object.keys(next.lead).length ? next.lead : null);
      for (const g of GROUPS) {
        for (const [k, value] of Object.entries(next[g.key])) {
          if (same(old[g.key][k], value)) continue;
          const id = k === '*' ? '*' : ctx.id(`${g.key}.${k}`);
          await put(g.object, id, g.key === 'bases' ? { ...value, hidden: fieldIds(ctx, id, (value as z.infer<typeof base>).hidden), readonly: fieldIds(ctx, id, (value as z.infer<typeof base>).readonly) } : value);
          if (g.key === 'bases' && id !== '*') await tellSeen(ctx, id, next.bases[k].hidden.filter((f) => !old.bases[k]?.hidden.includes(f)));
        }
      }
      // У роли, которую создаёт этот же документ, людей ещё нет: ничьих прав она не расширяет.
      if (ctx.before[key]) for (const line of rightsLines(old, next, ctx.name, field, true)) ctx.warn('rights', tr('Роль {name}: {line}{line2}', { name: ctx.name(`roles.${key}`), line: line[0].toLowerCase(), line2: line.slice(1) }), `rights.${key}`);
    }
  },
  async remove(ctx, [key, group, object]) {
    // Отметку руководителя уже убрал apply: он записывает все отметки роли разом.
    if (group === 'lead') return;
    const g = GROUPS.find((x) => x.key === (group as Group))!;
    await ctx.call('PUT', '/grants', { roleId: ctx.id(`roles.${key}`), object: g.object, objectId: object === '*' ? '*' : ctx.id(`${g.key}.${object}`), rights: null });
  },
});

function fieldIds(ctx: ApplyContext, baseId: string, keys: string[]): string[] {
  return keys.map((k) => {
    const f = ctx.names.byKey(`bases/${baseId}/fields`, k);
    if (!f || f.archived) throw bad(tr('В правах указано поле «{n}», которого в базе нет', { n: k }));
    return f.id;
  });
}
