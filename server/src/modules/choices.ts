// Правила компании: посмотреть ответы, поменять ответ, то же самое в едином документе настройки. Сами вопросы в shared/src/choices.ts.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CHOICE_IDS, CHOICES, choiceDef, dangerOf, mayChoose, sameChoice, tellChoice, wrongChoice, type ChoiceId, type Choices, type ChoicesReply } from '@crm/shared/choices';
import { later, mark, tr } from '@crm/shared/i18n';
import type { Cap } from '@crm/shared/rights';
import { me } from '../core/access.ts';
import { choiceChanged, loadChoices } from '../core/choices.ts';
import { coverRoutes } from '../core/coverage.ts';
import { bad, forbidden } from '../core/errors.ts';
import { audit, emit } from '../core/events.ts';
import { refreshLang } from '../core/lang.ts';
import { read } from '../core/read.ts';
import { needFresh } from './auth/session.ts';
import { registerConfigPart } from './config/registry.ts';

coverRoutes([{ part: 'choices' }, 'PUT /choices/:id']);

export default async function choices(app: FastifyInstance) {
  const { sql } = app;

  app.get('/choices', async (req): Promise<ChoicesReply> => {
    const { access } = me(req);
    const all = await loadChoices(sql);
    const may = CHOICE_IDS.filter((id) => mayChoose(access, id));
    return { values: Object.fromEntries(CHOICE_IDS.filter((id) => !choiceDef(id).quiet || may.includes(id)).map((id) => [id, all[id]])), may };
  });

  app.put('/choices/:id', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: z.enum(CHOICE_IDS as [ChoiceId, ...ChoiceId[]], 'Такого правила нет') }), req.params);
    const { value } = read(z.object({ value: z.unknown() }), req.body);
    if (!mayChoose(u.access, id)) throw forbidden(choiceDef(id).by === 'admin' ? 'Это правило меняет администратор' : 'Это правило вам менять нельзя');
    const wrong = wrongChoice(id, value);
    if (wrong) throw bad(wrong, { value: wrong });
    if (dangerOf(id, value)) needFresh(req);
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('settings:choices', 0))`;
      const before = (await loadChoices(tx))[id];
      if (sameChoice(before, value)) return;
      // Обычный ответ не храним: если в новой версии он станет другим, компания, которая ничего не выбирала, получит новый.
      if (sameChoice(value, choiceDef(id).usual)) await tx`update settings set value = value - ${id}::text where key = 'choices'`;
      else await tx`insert into settings (key, value) values ('choices', ${tx.json({ [id]: value } as never)}) on conflict (key) do update set value = settings.value || excluded.value`;
      await choiceChanged(tx, id, value, before, u.id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr(choiceDef(id).ask), data: { before: tellChoice(id, before), after: tellChoice(id, value) } });
      if (choiceDef(id).group === 'formats') await emit(tx, 'push', { userIds: 'all', topic: 'brand' });
    });
    if (choiceDef(id).group === 'formats') await refreshLang(sql);
    return { ok: true };
  });
}

// ——— Единый документ настройки ———

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время вида 22:00');
/** Вопрос, ответы и обычный ответ: агент выбирает по этому тексту. */
const tell = (id: ChoiceId): string => {
  const d = choiceDef(id);
  const none = 'none' in d && d.none ? tr('null: {text}', { text: tr(d.none) }) : '';
  const answers = d.kind === 'one' ? Object.entries(d.options).map(([k, text]) => `${k}: ${tr(text)}`).join('; ') : d.kind === 'yes' ? 'true / false' : d.kind === 'number' ? [`${d.min}…${d.max}`, none].filter(Boolean).join('; ') : d.kind === 'country' ? [tr('Код страны из двух букв, например GB'), none].join('; ') : '';
  const danger = Object.entries(d.danger ?? {}).map(([k, text]) => `${k}: ${tr(text)}`).join('; ');
  return [tr(d.ask), answers, tr('Обычно: {usual}.', { usual: tellChoice(id, d.usual) }), d.about && `${tr(d.about)}.`, danger && tr('Чем грозит: {danger}.', { danger })].filter(Boolean).join(' ');
};
function valueOf(id: ChoiceId): z.ZodType {
  const d = choiceDef(id);
  if (d.kind === 'yes') return z.boolean();
  if (d.kind === 'one') return z.enum(Object.keys(d.options) as [string, ...string[]]);
  if (d.kind === 'hours') return z.object({ from: clock, to: clock });
  if (d.kind === 'country') return z.string().refine((v) => !wrongChoice(id, v), 'Код страны из двух букв, например GB').nullable();
  const n = z.number().int().min(d.min).max(d.max);
  return d.none ? n.nullable() : n;
}
const doc = z.object(Object.fromEntries(CHOICE_IDS.map((id) => [id, valueOf(id).default(choiceDef(id).usual as never).describe(later(() => tell(id)))])));

/** Порог в сравнении и в истории увидел бы и тот, кому его знать не нужно. */
const lineOf = (id: ChoiceId, before: Choices, after: Choices) => (choiceDef(id).quiet
  ? tr('{ask} Меняется ответ', { ask: tr(choiceDef(id).ask) })
  : tr('{ask} Было: {was}. Станет: {now}', { ask: tr(choiceDef(id).ask), was: tellChoice(id, before[id]), now: tellChoice(id, after[id]) }));
const changed = (a: Choices, b: Choices) => CHOICE_IDS.filter((id) => !sameChoice(a[id], b[id]));
/** Ответ, который чем-то грозит и которого раньше не было. */
const dangers = (a: Choices | undefined, b: Choices) => CHOICE_IDS.filter((id) => !a || !sameChoice(a[id], b[id])).flatMap((id) => { const text = dangerOf(id, b[id]); return text ? [{ id, text }] : []; });

registerConfigPart<Choices>({
  tables: ['settings'], key: 'choices', title: mark('Правила компании'), single: true, watch: ['/choices'],
  cap: [...new Set<Cap>(['settings', ...CHOICE_IDS.map((id) => CHOICES[id].by).filter((by) => by !== 'admin')])],
  about: mark('Кто что может сам и с какого порога система вмешивается: утвердить свою ведомость, одобрить своё время, написать клиенту, кому сообщать о необычной активности. Одна строка это один вопрос'),
  schema: doc as unknown as z.ZodType<Choices>,
  human: (before: Choices | undefined, after: Choices | undefined) => (after && dangers(before, after).map((x) => x.text).join('. ')) || null,
  read: ({ db }) => loadChoices(db),
  visible: async (_ctx, user) => CHOICE_IDS.filter((id) => !choiceDef(id).quiet || mayChoose(user.access, id)),
  diff({ before, after }) {
    const lines = changed(before, after).map((id) => lineOf(id, before, after));
    return lines.length ? [{ part: 'choices', path: 'choices', kind: 'change', title: tr('Правила компании'), lines }] : [];
  },
  async apply(ctx) {
    // Первый день недели и вид дат сервер держит в памяти. После отмены их нужно вернуть.
    ctx.onEnd(refreshLang);
    for (const x of dangers(ctx.before, ctx.after)) ctx.warn('rights', x.text, `choices.${x.id}`);
    for (const id of changed(ctx.before, ctx.after)) await ctx.call('PUT', `/choices/${id}`, { value: ctx.after[id] });
  },
});
