// «Присмотр» в документе настройки: общие правила компании и то, чем отличаются отдельные процессы.
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import { ACTS, BOSSES, CAUSES, rulesOf, rulesText, TELLS, type WatchRules, type WatchSettings } from '@crm/shared/watch';
import { same } from '@crm/shared/config/doc';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { loadSettings, plain, ruleShape, settingsSchema, TITLE } from './settings.ts';

const DRAFTS: Record<WatchSettings['drafts'], string> = { none: mark('не видны'), time: mark('видно, что есть и когда менялся'), text: mark('можно прочитать') };
const PEOPLE: Record<WatchSettings['people'], string> = { both: mark('руководителям и тем, кто следит за процессом'), lead: mark('только руководителям'), own: mark('только тем, кто следит за процессом'), none: mark('только администратору') };
/** Те же настройки, но словами: сравнение читает человек. */
const spoken = (s: WatchSettings) => {
  const all = (names: Record<string, string>, list: string[]) => list.map((k) => tr(names[k]));
  return {
    ...s, drafts: tr(DRAFTS[s.drafts]), people: tr(PEOPLE[s.people]), rules: { ...s.rules, about: all(CAUSES, s.rules.about), to: all(BOSSES, s.rules.to), tell: tr(TELLS[s.rules.tell]) },
    acts: { lead: all(ACTS, s.acts.lead), own: all(ACTS, s.acts.own), watch: all(ACTS, s.acts.watch) },
  };
};

registerConfigPart<WatchSettings>({
  tables: ['settings'], key: 'oversight', title: TITLE, single: true, cap: 'settings', watch: ['/settings/watch'], rights: true,
  about: mark('Когда считать, что работа встала, кому и когда об этом писать, что видно о людях и что можно сделать с чужой заявкой. Одно на всю компанию; чем отличается отдельный процесс, записано в разделе watch.'),
  schema: settingsSchema as unknown as z.ZodType<WatchSettings>,
  human: (before, after) => (after.drafts === 'text' && before?.drafts !== 'text' ? tr('Руководители смогут читать то, что сотрудники ещё не отправили. Такое решение принимает человек') : null),
  read: async ({ db }) => plain(await loadSettings(db)),
  diff({ before: from, after: to, name }) {
    const [before, after] = [spoken(from), spoken(to)];
    const { rules, steps, shows, acts, ...top } = settingsSchema.shape;
    const inner = (key: 'rules' | 'steps' | 'shows' | 'acts', x: { unwrap: () => { shape: object } }) => describeProps(x.unwrap().shape as never, before[key] as never, after[key] as never, name);
    const lines = [...inner('rules', rules), ...describeProps(top as never, before as never, after as never, name), ...inner('steps', steps), ...inner('shows', shows), ...inner('acts', acts)];
    return lines.length ? [{ part: 'oversight', path: 'oversight', kind: 'change', title: tr(TITLE), lines }] : [];
  },
  async apply(ctx) {
    if (same(ctx.before, ctx.after)) return;
    if (ctx.after.drafts === 'text' && ctx.before.drafts !== 'text') ctx.warn('rights', tr('Чужие черновики можно будет прочитать'), 'oversight');
    if (ctx.after.keep && (!ctx.before.keep || ctx.after.keep < ctx.before.keep)) ctx.warn('loss', tr('Закрытые случаи старше {n} {n|месяца|месяцев|месяцев} удалятся без возврата', { n: ctx.after.keep }), 'oversight');
    await ctx.call('PUT', '/settings/watch', ctx.after);
  },
});

const own = z.object(Object.fromEntries(Object.entries({ ...ruleShape, hours: z.union([z.literal('usual'), ruleShape.hours.unwrap()]).describe('Порог. Рабочих часов на шаге; usual: сравнивать с обычным временем шага') })
  // null возвращает общее правило: так записан откат того, чего раньше не выбирали.
  .map(([k, x]) => [k, (x as z.ZodType).nullable().optional().describe(later(() => tr('{about}. null или нет: как у всех', { about: tr((x as z.ZodType).description ?? '') })))])));
const watch = z.object({
  processes: z.record(z.string().regex(/^processes\.[a-z][a-z0-9_]*$/, 'Нужен адрес процесса, например processes.payment'), own.nullable()).default({})
    .describe('Правила процессов. Ключ это адрес процесса, внутри только то, чем он отличается от общих правил из раздела oversight'),
});
type Own = Partial<Omit<WatchRules, 'hours'>> & { hours?: number | 'usual' | null };
interface Doc {
  processes: Record<string, Record<string, unknown> | null>;
}
/** Что выбрано на самом деле. В документе порог «обычное время» назван словом: null там значит «как у всех». */
const live = (d: Doc): Record<string, Partial<WatchRules>> => Object.fromEntries(Object.entries(d.processes).flatMap(([key, r]) => {
  const set = Object.entries((r ?? {}) as Own).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, k === 'hours' && v === 'usual' ? null : v]);
  return set.length ? [[key, Object.fromEntries(set) as Partial<WatchRules>] as const] : [];
}));

registerConfigPart<Doc>({
  tables: [], key: 'watch', title: mark('Присмотр'), single: true, cap: 'processes', needs: ['processes', 'oversight'], watch: ['/watch/rules'],
  about: mark('Чем у отдельного процесса отличаются правила «Присмотра»: когда считать, что заявка застряла, и кому об этом писать. Сами случаи в документ не входят.'),
  schema: watch as unknown as z.ZodType<Doc>,
  async read({ db, ref }) {
    const list = await db<{ id: string; watch: Partial<WatchRules> }[]>`select id, watch from processes where watch is not null and archived_at is null`;
    return { processes: Object.fromEntries(list.flatMap((p) => { const key = ref('processes', p.id); return key ? [[key, { ...p.watch, ...(p.watch.hours === null ? { hours: 'usual' } : {}) }] as const] : []; }).sort(([a], [b]) => (a < b ? -1 : 1))) };
  },
  diff({ before, after, name }) {
    const [a, b] = [live(before), live(after)];
    const lines = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k])).map((k) => `${name(k)}: ${b[k] ? rulesText(rulesOf(b[k])) : tr('как у всех')}`);
    return lines.length ? [{ part: 'watch', path: 'watch', kind: 'change', title: tr('Присмотр'), lines }] : [];
  },
  async apply(ctx) {
    const [a, b] = [live(ctx.before), live(ctx.after)];
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) if (!same(a[key], b[key])) await ctx.call('PUT', `/watch/rules/${ctx.id(key)}`, { rules: b[key] ?? null });
  },
});
