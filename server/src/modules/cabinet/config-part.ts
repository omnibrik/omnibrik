// Личный кабинет и учёт времени в документе настройки. Кто сколько работал и что изменил в профиле, это данные людей, их здесь нет.
import { z } from 'zod';
import { BLOCK_IDS, BLOCKS, firstBlock, firstField, MODE_IDS, MODES, OWN_FIELDS, type BlockId, type CabinetSettings, type Line, type Mode } from '@crm/shared/cabinet';
import { same } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { TIME_DEFAULT, type TimeSettings } from '@crm/shared/worktime';
import { bad } from '../../core/errors.ts';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../config/registry.ts';
import { loadRules } from './rules.ts';
import { loadTime, syncHours } from './time.ts';

const roleKey = z.string().regex(/^roles\.[a-z][a-z0-9_]*$/, 'Нужен адрес роли, например roles.lead');

// ——— Личный кабинет ———

const mode = z.enum(MODE_IDS as [Mode, ...Mode[]]);
const modesText = () => MODE_IDS.map((m) => `${m}: ${tr(MODES[m]).toLowerCase()}`).join(', ');
/** null возвращает значение по умолчанию: так записан откат того, чего раньше не выбирали. */
const chosen = <T extends object>(x: T) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null)) as { [K in keyof T]: Exclude<T[K], null> };
const blocks = z.partialRecord(z.enum(BLOCK_IDS), mode.nullable()).transform(chosen);
// Поля карточки зовутся ключами базы staff, свои поля профиля начинаются с @.
const fields = z.record(z.string().regex(/^(@[a-z]+|[a-z][a-z0-9_]*)$/, 'Ключ поля базы «Сотрудники» или своё поле: @photo, @name'), mode.nullable()).transform(chosen);
const cabinet = z.object({
  blocks: blocks.default({}).describe(later(() => tr('Блоки. Порядок ключей это порядок вкладок. Здесь только то, что выбрал администратор: чего нет или null, то по умолчанию (последнее в скобках). {list}', { list: BLOCK_IDS.map((id) => `${id}: ${tr(BLOCKS[id].name)} (${BLOCKS[id].modes.join(', ')})`).join('; ') }))),
  fields: fields.default({}).describe(later(() => tr('Поля профиля. Порядок ключей это порядок на экране. Чего нет или null, то по умолчанию: {list}, st_job и st_hired view, st_phone и st_birth ask, остальные поля карточки hidden. {modes}. Свои поля: {own}; остальные это ключи полей базы bases.staff. Логин, роли и поля, от которых зависит зарплата, сотрудник не меняет', { list: OWN_FIELDS.map((f) => `${f.id} ${f.mode}`).join(', '), modes: modesText(), own: OWN_FIELDS.map((f) => `${f.id} (${f.modes.join(', ')})`).join(', ') }))),
  roles: z.record(roleKey, z.object({ blocks: blocks.default({}).describe('Блоки'), fields: fields.default({}).describe('Поля') }).nullable()).transform(chosen).default({}).describe('Отличия ролей. Ключ это адрес роли, внутри только то, что у неё не как у всех. Если ролей несколько, действует самое широкое'),
});
type Doc = z.output<typeof cabinet>;

/** Ключи полей базы «Сотрудники» ↔ их id. Свои поля профиля зовутся одинаково везде. */
async function fieldNames({ names }: Pick<ReadContext, 'names'>, staffId: string | null) {
  const scope = `bases/${staffId}/fields`;
  return {
    key: (id: string): string | null => (id.startsWith('@') ? id : staffId ? names.key(scope, id) : null),
    id: (key: string): string => {
      if (key.startsWith('@')) return key;
      const found = staffId ? names.byKey(scope, key) : undefined;
      if (!found) throw bad(tr('Личный кабинет: в базе «Сотрудники» нет поля «{name}»', { name: key }));
      return found.id;
    },
  };
}
registerConfigPart<Doc>({
  tables: ['settings'], key: 'cabinet', title: mark('Личный кабинет'), single: true, cap: 'settings', needs: ['roles', 'bases'], watch: ['/settings/cabinet'], rights: true,
  about: mark('Что сотрудник видит о себе и что меняет сам, а что только с подтверждения отдела кадров. Для разных ролей может отличаться.'),
  schema: cabinet as unknown as z.ZodType<Doc>,
  async read(ctx) {
    const { settings, saved, staff } = await loadRules(ctx.db);
    // Значения по умолчанию не выгружаем: они появляются вместе с полями базы, и чужой шаблон с базой «Сотрудники» менял бы и этот раздел.
    const own = <T extends Line>(list: T[], picked: { id: string }[] | undefined) => list.filter((x) => picked?.some((y) => y.id === x.id));
    const names = await fieldNames(ctx, staff?.id ?? null);
    const byKey = (list: [string, Mode][]) => Object.fromEntries(list.flatMap(([id, m]) => { const key = names.key(id); return key ? [[key, m] as const] : []; }));
    const roles = Object.entries(settings.roles).flatMap(([id, r]) => { const key = ctx.ref('roles', id); return key ? [[key, { blocks: r.blocks, fields: byKey(Object.entries(r.fields)) }] as const] : []; });
    return { blocks: Object.fromEntries(own(settings.blocks, saved?.blocks).map((b) => [b.id, b.mode])), fields: byKey(own(settings.fields, saved?.fields).map((f) => [f.id, f.mode])), roles: Object.fromEntries(roles.sort(([a], [b]) => (a < b ? -1 : 1))) } as Doc;
  },
  diff({ before, after, name }) {
    const lines: string[] = [];
    const compare = (a: Record<string, Mode | undefined>, b: Record<string, Mode | undefined>, title: (key: string) => string, first: ((key: string) => Mode) | null, prefix = '') => {
      const say = (m: Mode | undefined) => (m ? MODES[m].toLowerCase() : tr('как у всех'));
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const [x, y] = [a[key] ?? first?.(key), b[key] ?? first?.(key)];
        if (x !== y) lines.push(`${prefix}${title(key)}: ${say(x)} → ${say(y)}`);
      }
    };
    const block = (k: string) => tr('«{name}»', { name: BLOCKS[k as BlockId].name });
    const field = (k: string) => { const own = OWN_FIELDS.find((f) => f.id === k); return own ? tr('«{name}»', { name: own.name }) : name(`bases.staff.fields.${k}`); };
    compare(before.blocks, after.blocks, block, (k) => firstBlock(k as BlockId));
    compare(before.fields, after.fields, field, firstField);
    for (const key of new Set([...Object.keys(before.roles), ...Object.keys(after.roles)])) {
      const [a, b] = [before.roles[key], after.roles[key]];
      compare(a?.blocks ?? {}, b?.blocks ?? {}, block, null, `${name(key)}. `);
      compare(a?.fields ?? {}, b?.fields ?? {}, field, null, `${name(key)}. `);
    }
    if (!lines.length && (Object.keys(before.blocks).join() !== Object.keys(after.blocks).join() || Object.keys(before.fields).join() !== Object.keys(after.fields).join())) lines.push(tr('Меняется порядок'));
    return lines.length ? [{ part: 'cabinet', path: 'cabinet', kind: 'change', title: tr('Личный кабинет'), lines }] : [];
  },
  async apply(ctx: ApplyContext<Doc>) {
    const { settings: now, fields: known, staff } = await loadRules(ctx.tx);
    const names = await fieldNames(ctx, staff?.id ?? null);
    // Полный список прежней версии о новых блоках не знает, но порядок остальных в нём настоящий. Недостающее встанет в конец.
    const LATER = ['look'];
    // Документ назвал одно поле там, где раньше всё было по умолчанию: порядок остальных от этого не меняется.
    const fill = <T extends string>(was: object, list: Line<T>[], all: Line<T>[]): Line<T>[] => (!list.length || Object.keys(was).length ? list : all.every((x) => LATER.includes(x.id) || list.some((y) => y.id === x.id)) ? list : all.map((x) => list.find((y) => y.id === x.id) ?? x));
    // Поля, которые кабинет не показывает отдельно, например «Команда» из карточки, в документ не входят.
    const ids = (r: Record<string, Mode | undefined>) => Object.entries(r).map(([key, m]) => ({ id: names.id(key), mode: m! })).filter((x) => known.some((f) => f.field.id === x.id));
    const body: CabinetSettings = {
      blocks: fill(ctx.before.blocks, Object.entries(ctx.after.blocks).map(([id, m]) => ({ id: id as BlockId, mode: m! })), now.blocks), fields: fill(ctx.before.fields, ids(ctx.after.fields), now.fields),
      roles: Object.fromEntries(Object.entries(ctx.after.roles).map(([key, r]) => [ctx.id(key), { blocks: r.blocks, fields: Object.fromEntries(ids(r.fields).map((x) => [x.id, x.mode])) }])),
    };
    await ctx.call('PUT', '/settings/cabinet', body);
  },
});

// ——— Учёт времени ———

const D = TIME_DEFAULT;
const time = z.object({
  activity: z.boolean().default(D.activity).describe('Считать активную работу. Минуты, когда вкладка на экране и человек в ней что-то делает. Нажатия, экран и страницы не записываются'),
  shifts: z.boolean().default(D.shifts).describe('Смена по кнопке. Начать, перерыв, закончить; тогда в табель идут смены, а не активность'),
  off: z.array(roleKey).default(D.off).describe('Роли без учёта. Адреса ролей, у которых время не записывается совсем. Если у человека несколько ролей, достаточно одной из них'),
  maxShift: z.number().int().min(4).max(24).default(D.maxShift).describe('Забытая смена. Через сколько часов система закроет её сама, от 4 до 24'),
});
type TimeDoc = z.output<typeof time>;
registerConfigPart<TimeDoc>({
  tables: ['settings'], key: 'worktime', title: mark('Учёт рабочего времени'), single: true, cap: 'settings', needs: ['roles'], watch: ['/settings/time'],
  about: mark('Ведётся ли учёт времени, за кем и как. Сами отметки и табель в документ не входят. Во многих странах о таком учёте нужно письменно сообщить сотрудникам.'),
  schema: time as unknown as z.ZodType<TimeDoc>,
  human: (a: TimeDoc | undefined, b: TimeDoc | undefined) =>
    b && ((b.activity && !a?.activity) || (b.shifts && !a?.shifts) || (a && a.off.some((r) => !b.off.includes(r)))) ? tr('За людьми начнут учитывать время. Во многих странах об этом нужно сначала письменно им сообщить, поэтому включает человек') : null,
  async read({ db, ref }) {
    const s = await loadTime(db);
    return { ...s, off: s.off.flatMap((id) => ref('roles', id) ?? []).sort() } as TimeDoc;
  },
  diff({ before, after, name }) {
    const lines = describeProps(time.shape, before, after, name);
    return lines.length ? [{ part: 'worktime', path: 'worktime', kind: 'change', title: tr('Учёт рабочего времени'), lines }] : [];
  },
  async apply(ctx) {
    ctx.onEnd(syncHours);
    if (same(ctx.before, ctx.after)) return;
    await ctx.call('PUT', '/settings/time', { ...ctx.after, off: ctx.after.off.map((key) => ctx.id(key)) } satisfies TimeSettings);
    if ((ctx.after.activity && !ctx.before.activity) || (ctx.after.shifts && !ctx.before.shifts)) ctx.warn('note', tr('Учёт времени включится сразу, и сотрудники получат об этом уведомление. Во многих странах о таком учёте нужно сообщить им письменно'), 'worktime');
  },
});
