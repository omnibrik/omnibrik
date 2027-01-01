// График смен для ключей API и ИИ-агента: составить, поправить, опубликовать, решить обмен. «Составь график на неделю» это schedule.get, schedule.plan и schedule.publish.
import { z } from 'zod';
import type { Directory } from '@crm/shared/directory';
import { mark, tr } from '@crm/shared/i18n';
import { addDays } from '@crm/shared/report';
import { FACTS, isAwayOn, problemText, repeatDays, weekdayOf, type BoardPerson, type MyShifts, type OnShiftNow, type ShiftBoard, type ShiftBody, type ShiftEdited, type ShiftView } from '@crm/shared/shifts';
import { decimalHours } from '@crm/shared/worktime';
import { coverRoutes } from '../../core/coverage.ts';
import { bad } from '../../core/errors.ts';
import { companyToday } from '../../core/lang.ts';
import { registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { choose, refSchema, time } from '../api/names.ts';
import type { Edited } from './edit.ts';

coverRoutes(
  [{ part: 'shiftKinds' }, 'POST /shifts/kinds', 'PATCH /shifts/kinds/:id', 'PUT /shifts/kinds/order', 'POST /shifts/kinds/:id/archive', 'POST /shifts/kinds/:id/restore'],
  [{ part: 'shiftNeeds' }, 'POST /shifts/needs', 'PATCH /shifts/needs/:id', 'POST /shifts/needs/:id/archive', 'POST /shifts/needs/:id/restore'], [{ part: 'shiftRules' }, 'PUT /settings/shifts'],
  [{ op: ['schedule.plan', 'schedule.change', 'schedule.remove'] }, 'POST /shifts/edit'], [{ op: 'schedule.undo' }, 'POST /shifts/edits/:id/undo'], [{ op: 'schedule.copy' }, 'POST /shifts/copy'],
  [{ op: 'schedule.publish' }, 'POST /shifts/publish'], [{ op: 'schedule.discard' }, 'POST /shifts/discard'], [{ op: 'schedule.wish' }, 'POST /shifts/wishes'], [{ op: 'schedule.take' }, 'POST /shifts/:id/take'], [{ op: 'schedule.swap' }, 'POST /shifts/:id/ask'],
  [{ op: 'schedule.decide' }, 'POST /shifts/asks/:id/agree', 'POST /shifts/asks/:id/approve', 'POST /shifts/asks/:id/decline', 'POST /shifts/asks/:id/cancel'],
);
registerScope({ id: 'schedule', name: mark('График смен'), about: mark('Кто и когда работает: составить график, опубликовать, решить обмен. Чей график можно менять, решают роли самого человека'), caps: { read: ['schedule'], write: ['schedule'] } });

const day = z.iso.date();
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const who = z.string().min(1).max(200);
const DAY = '2026-12-07';
const END = '2026-12-13';
const period = { from: day.describe('С какого дня, ГГГГ-ММ-ДД'), to: day.describe('По какой день включительно, не больше 62 дней') };
const team = who.optional().describe('Только эта команда вместе с вложенными: название или id');
const shiftOut = z.object({
  id: z.string().describe('id смены'), person: refSchema.nullable().describe('Кто работает. null: свободная смена'), day: z.string().describe('День, когда смена начинается'), from: z.string().describe('Начало, ЧЧ:ММ'), to: z.string().describe('Конец, ЧЧ:ММ. Не позже начала: на следующий день'),
  rest: z.number().describe('Перерыв, минут'), hours: z.number().describe('Рабочих часов без перерыва'), kind: refSchema.nullable().describe('Вид смены'), role: refSchema.nullable().describe('В какой роли'), team: refSchema.nullable().describe('Команда'), note: z.string().describe('Заметка'),
  draft: z.enum(['new', 'changed', 'gone']).nullable().describe('Чем отличается от опубликованного: new новая, changed изменена, gone будет убрана, null люди уже видят её такой'),
});
const warning = z.object({ person: refSchema.describe('Сотрудник'), day: z.string().describe('День'), text: z.string().describe('Что не так'), forbidden: z.boolean().describe('true: правила компании не дадут опубликовать') });
const gap = z.object({ need: z.string().describe('Что нужно'), day: z.string().describe('День'), from: z.string().describe('С какого часа не хватает'), to: z.string().describe('До какого'), have: z.number().describe('Сколько людей есть'), people: z.number().describe('Сколько нужно') });

// Раздел «График смен» уже проверен, а чей график можно менять, решают роли самого человека: администратор, право schedule или руководитель команды.
const directory = (ctx: OperationContext) => ctx.whole<Directory>('GET', '/directory');
const boardOf = (ctx: OperationContext, from: string, to: string, teamId?: string | null) => ctx.whole<ShiftBoard>('GET', `/shifts?from=${from}&to=${to}${teamId ? `&team=${teamId}` : ''}`);
const teamOf = (d: Directory, name: string) => choose(d.teams, name, tr('Команды «{name}» нет', { name }));
const roleOf = (d: Directory, name: string) => choose(d.roles, name, tr('Роли «{name}» нет', { name }));
const kindOf = (b: ShiftBoard, name: string) => choose(b.kinds, name, tr('Вида смены «{name}» нет. Укажите from и to или создайте вид в настройке, раздел shiftKinds', { name }));
const personOf = (list: BoardPerson[], name: string): BoardPerson => choose(list, name, tr('Сотрудника «{name}» нет, или его график ведёте не вы', { name }));
const refTo = (list: { id: string; name: string }[], id: string | null) => { const x = id ? list.find((y) => y.id === id) : undefined; return x ? { id: x.id, name: x.name } : null; };
const toOut = (s: ShiftView, d: Directory, kinds: ShiftBoard['kinds']): z.input<typeof shiftOut> => ({
  id: s.id, person: refTo(d.users, s.userId), day: s.day, from: s.from, to: s.to, rest: s.rest, hours: decimalHours(s.minutes), kind: refTo(kinds, s.kindId), role: refTo(d.roles, s.roleId), team: refTo(d.teams, s.teamId), note: s.note, draft: s.draft,
});
const warningsOf = (b: ShiftBoard): z.input<typeof warning>[] => b.problems.map((p) => ({ person: refTo(b.people, p.userId) ?? { id: p.userId, name: '' }, day: p.day, text: problemText(p), forbidden: !!p.deny }));
const gapsOf = (b: ShiftBoard): z.input<typeof gap>[] => b.gaps.flatMap((g) => { const n = b.needs.find((x) => x.id === g.needId); return n ? [{ need: n.name, day: g.day, from: g.from, to: g.to, have: g.have, people: n.people }] : []; });

registerOperation({
  id: 'schedule.get', title: mark('График смен'), about: mark('Кто и когда работает за период: люди с ролями, отпусками и днями «не могу», смены, свободные смены, предупреждения и часы, когда людей не хватает. С этого начинают, когда просят составить график. Черновик видит только тот, кто ведёт график.'), scope: 'schedule', kind: 'read',
  words: mark('расписание смен на неделю на месяц кто работает завтра рабочий график сотрудников опоздал не вышел дежурство schedule roster rota shifts'),
  input: z.object({ ...period, team }), example: { from: DAY, to: END },
  output: z.object({
    people: z.array(refSchema.extend({
      team: refSchema.nullable().describe('Команда'), roles: z.array(z.string()).describe('Роли'), away: z.object({ from: z.string().describe('С'), until: z.string().nullable().describe('По какой день, null без срока') }).nullable().describe('Отпуск'),
      cannot: z.array(z.object({ day: z.string().describe('День'), note: z.string().describe('Почему') })).describe('Дни, в которые человек просил не ставить'), manage: z.boolean().describe('Можно ли менять его график'),
    })).describe('Сотрудники'),
    shifts: z.array(shiftOut).describe('Смены по порядку'), warnings: z.array(warning).describe('Что не так с графиком'), gaps: z.array(gap).describe('Когда людей не хватает'),
    kinds: z.array(refSchema.extend({ from: z.string().describe('Начало'), to: z.string().describe('Конец'), rest: z.number().describe('Перерыв, минут') })).describe('Виды смен: их можно назвать в schedule.plan'),
    needs: z.array(z.object({ name: z.string().describe('Название'), role: z.string().describe('Роль'), team: z.string().nullable().describe('Команда, null все'), days: z.array(z.number()).describe('Дни недели, 1 понедельник'), from: z.string().describe('С'), to: z.string().describe('До'), people: z.number().describe('Сколько людей') })).describe('Сколько людей нужно'),
    days_off: z.array(z.string()).describe('Выходные и праздники компании'), min_rest: z.number().describe('Сколько часов отдыха нужно между сменами'), drafts: z.number().describe('Сколько изменений ждут публикации'),
    facts: z.array(z.object({ person: refSchema.describe('Сотрудник'), day: z.string().describe('День'), from: z.string().nullable().describe('Пришёл'), to: z.string().nullable().describe('Ушёл'), hours: z.number().describe('Отработано'), marks: z.array(z.string()).describe('Опоздание, раньше конца, не вышел, сверх смены') })).nullable().describe('Как было на самом деле. null: учёт времени не ведётся или закрыт'),
    asks: z.array(z.object({ id: z.string().describe('id просьбы для schedule.decide'), person: refSchema.describe('Кто просит'), to: refSchema.nullable().describe('С кем'), day: z.string().describe('День смены'), kind: z.enum(['swap', 'give', 'take']).describe('swap обмен, give отдаёт, take просит свободную'), warnings: z.array(z.string()).describe('Чем это плохо') })).describe('Просьбы, которые ждут вашего решения'),
  }),
  run: async (q, ctx) => {
    const d = await directory(ctx);
    const b = await boardOf(ctx, q.from, q.to, q.team && teamOf(d, q.team).id);
    const person = (id: string) => refTo(d.users, id) ?? { id, name: '' };
    return {
      people: b.people.map((p) => ({ id: p.id, name: p.name, team: refTo(d.teams, p.teamId), roles: p.roleIds.flatMap((r) => refTo(d.roles, r)?.name ?? []), away: p.away && { from: p.away.from, until: p.away.until }, cannot: Object.entries(p.cant).map(([x, note]) => ({ day: x, note })), manage: p.manage })),
      shifts: b.shifts.map((s) => toOut(s, d, b.kinds)), warnings: warningsOf(b), gaps: gapsOf(b), kinds: b.kinds.map((k) => ({ id: k.id, name: k.name, from: k.from, to: k.to, rest: k.rest })),
      needs: b.needs.map((n) => ({ name: n.name, role: refTo(d.roles, n.roleId)?.name ?? '', team: refTo(d.teams, n.teamId)?.name ?? null, days: n.days, from: n.from, to: n.to, people: n.people })), days_off: b.off, min_rest: b.rules.minRest, drafts: b.drafts,
      facts: b.facts && b.facts.map((x) => ({ person: person(x.userId), day: x.day, from: x.from, to: x.to, hours: decimalHours(x.minutes), marks: x.marks.map((m) => tr(FACTS[m.kind])) })),
      asks: b.asks.map((a) => ({ id: a.id, person: person(a.userId), to: a.toUserId ? person(a.toUserId) : null, day: a.shift.day, kind: a.kind, warnings: a.warn })),
    };
  },
});

const line = z.strictObject({
  people: z.array(who).max(200).default([]).describe('Кому поставить: имена или id. Пусто: свободная смена, её возьмёт кто-то из людей'),
  kind: z.string().max(100).optional().describe('Вид смены: название или id из schedule.get. Время, перерыв и цвет берутся из него'), from: clock.optional().describe('Начало, ЧЧ:ММ. Вместо kind или чтобы изменить его время'), to: clock.optional().describe('Конец, ЧЧ:ММ. Не позже начала: на следующий день'),
  rest: z.number().int().min(0).max(720).optional().describe('Перерыв, минут'), role: who.optional().describe('В какой роли: название или id. Нужна, если у человека их несколько, и для свободной смены'), team: who.optional().describe('Только для свободной смены: чья она'), note: z.string().max(300).default('').describe('Заметка, её увидит сотрудник'),
  days: z.array(z.number().int().min(1).max(7)).max(7).optional().describe('Дни недели, 1 понедельник: [1,2,3,4,5]. Без days, dates и cycle: рабочие дни компании'), dates: z.array(day).max(366).optional().describe('Только эти даты'),
  cycle: z.strictObject({ on: z.number().int().min(1).max(31).describe('Сколько дней подряд работает'), off: z.number().int().min(0).max(31).describe('Сколько отдыхает'), start: day.optional().describe('Первый рабочий день круга. Без него начало периода; второй бригаде 2/2 ставят на два дня позже') }).optional().describe('График «2 через 2» и любой другой круг'),
  count: z.number().int().min(1).max(50).default(1).describe('Сколько таких свободных смен на каждый день. Для людей не действует'),
});
registerOperation({
  id: 'schedule.plan', title: mark('Составить график смен'), about: mark('Ставит смены людям на период: каждому по дням недели, по датам или по кругу вроде 2/2. Получается черновик: люди его не видят, пока не вызван schedule.publish. В ответе предупреждения и часы, где людей не хватает: поправьте их до публикации. В отпуск смены не ставятся.'), scope: 'schedule', kind: 'write',
  words: mark('составь график на неделю на месяц расписание поставить смену назначить смены сотрудникам 2/2 5/2 сутки через трое ночная свободная смена create schedule plan roster'),
  input: z.object({ ...period, shifts: z.array(line).min(1).max(200).describe('Кому какие смены'), replace: z.boolean().default(true).describe('true: у этих людей в эти дни прежние смены убираются. false: добавить ещё одну') }),
  example: { from: DAY, to: END, shifts: [{ people: ['Анна', 'Борис'], kind: 'День', days: [1, 2, 3, 4, 5] }, { people: ['Вера'], from: '20:00', to: '08:00', rest: 60, cycle: { on: 2, off: 2 } }] },
  output: z.object({
    added: z.number().describe('Сколько смен поставлено в черновик'), skipped: z.array(z.object({ person: refSchema.describe('Сотрудник'), day: z.string().describe('День'), why: z.string().describe('Почему') })).describe('Куда смена не поставлена'),
    warnings: z.array(warning).describe('Что не так с графиком за этот период'), gaps: z.array(gap).describe('Когда людей всё ещё не хватает'), drafts: z.number().describe('Сколько изменений этого периода ждут публикации'), edit: z.string().nullable().describe('Номер правки для schedule.undo'),
  }),
  trace: (out, q) => ({ from: q.from, to: q.to, added: out.added, edit: out.edit }), back: (out) => (out.edit ? tr('Вернуть как было: write schedule.undo с edit: "{id}"', { id: out.edit }) : null),
  run: async (q, ctx) => {
    const d = await directory(ctx);
    const b = await boardOf(ctx, q.from, q.to);
    const all = b.people.filter((p) => p.manage && p.active);
    const add: ShiftBody[] = [];
    const skipped: { person: { id: string; name: string }; day: string; why: string }[] = [];
    for (const s of q.shifts) {
      const kind = s.kind === undefined ? null : kindOf(b, s.kind);
      const [from, to] = [s.from ?? kind?.from, s.to ?? kind?.to];
      if (!from || !to) throw bad(tr('Укажите kind или время: from и to'));
      if ([s.days, s.dates, s.cycle].filter(Boolean).length > 1) throw bad(tr('Укажите что-то одно: days, dates или cycle'));
      const start = s.cycle?.start && s.cycle.start > q.from ? s.cycle.start : q.from;
      // Круг, который начался раньше периода, продолжается, а не начинается заново.
      const turn = s.cycle?.start && s.cycle.start < q.from ? Math.round((Date.parse(q.from) - Date.parse(s.cycle.start)) / 86_400_000) : 0;
      const slots = s.cycle ? Array.from({ length: s.cycle.on + s.cycle.off }, (_, i) => ((i + turn) % (s.cycle!.on + s.cycle!.off) < s.cycle!.on ? 0 : null)) : [];
      const outside = s.dates?.find((x) => x < q.from || x > q.to);
      if (outside) throw bad(tr('Дата {day} вне периода from и to', { day: outside }));
      const days = s.dates ?? (s.cycle ? repeatDays({ by: 'cycle', slots }, { from: start, to: q.to }).map((x) => x.day)
        : s.days ? repeatDays({ by: 'week', days: s.days }, q).map((x) => x.day) : repeatDays({ by: 'week', days: [1, 2, 3, 4, 5, 6, 7] }, q).map((x) => x.day).filter((x) => !b.off.includes(x)));
      const base = { roleId: s.role === undefined ? null : roleOf(d, s.role).id, kindId: kind?.id ?? null, from, to, rest: s.rest ?? kind?.rest ?? 0, note: s.note };
      if (!s.people.length) {
        const teamId = s.team === undefined ? null : teamOf(d, s.team).id;
        for (const x of days) for (let i = 0; i < s.count; i++) add.push({ ...base, userId: null, teamId, day: x });
      }
      for (const p of new Map(s.people.map((x) => personOf(all, x)).map((x) => [x.id, x])).values()) for (const x of days) {
        if (isAwayOn(p.away, x)) skipped.push({ person: { id: p.id, name: p.name }, day: x, why: tr('Отпуск') });
        else add.push({ ...base, userId: p.id, teamId: p.teamId, day: x });
      }
    }
    if (!add.length) throw bad(skipped.length ? tr('Все эти дни приходятся на отпуск') : tr('В этом периоде нет подходящих дней'));
    const r = await ctx.whole<ShiftEdited>('POST', '/shifts/edit', { add, replace: q.replace });
    const after = await boardOf(ctx, q.from, q.to);
    return { added: r.added.length, skipped, warnings: warningsOf(after), gaps: gapsOf(after), drafts: after.drafts, edit: r.edit };
  },
});

const edited = z.object({ edit: z.string().nullable().describe('Номер правки для schedule.undo. null: ничего не изменилось'), changed: z.number().describe('Сколько смен затронуто') });
const undoLine = (out: { edit: string | null }) => (out.edit ? tr('Вернуть как было: write schedule.undo с edit: "{id}"', { id: out.edit }) : null);
registerOperation({
  id: 'schedule.change', title: mark('Изменить смену'), about: mark('Переносит смену на другой день, меняет время, человека или заметку. Правка попадает в черновик: люди узнают о ней после schedule.publish.'), scope: 'schedule', kind: 'write',
  words: mark('перенести смену поменять время смены заменить сотрудника на смене move shift reschedule'),
  input: z.object({
    shift: z.guid().describe('id смены из schedule.get'), person: z.union([who, z.null()]).optional().describe('Кто работает: имя или id. null делает смену свободной'), day: day.optional().describe('Новый день'), kind: z.string().max(100).optional().describe('Вид смены: берётся его время и перерыв'),
    from: clock.optional().describe('Начало, ЧЧ:ММ'), to: clock.optional().describe('Конец, ЧЧ:ММ'), rest: z.number().int().min(0).max(720).optional().describe('Перерыв, минут'), role: z.union([who, z.null()]).optional().describe('Роль: название или id, null убирает'), note: z.string().max(300).optional().describe('Заметка'),
  }),
  example: { shift: '0199f1c0-0000-7000-8000-000000000000', day: DAY }, output: edited, trace: (out, q) => ({ shift: q.shift, edit: out.edit }), back: undoLine,
  run: async (q, ctx) => {
    const d = q.role ? await directory(ctx) : null;
    const today = companyToday();
    const b = q.person || q.kind !== undefined ? await boardOf(ctx, q.day ?? today, q.day ?? today) : null;
    const kind = q.kind === undefined ? null : kindOf(b!, q.kind);
    const patch = {
      ...(kind ? { kindId: kind.id, from: kind.from, to: kind.to, rest: kind.rest } : {}), ...(q.person === undefined ? {} : { userId: q.person === null ? null : personOf(b!.people.filter((p) => p.manage), q.person).id }), ...(q.role === undefined ? {} : { roleId: q.role === null ? null : roleOf(d!, q.role).id }),
      ...(q.day ? { day: q.day } : {}), ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), ...(q.rest === undefined ? {} : { rest: q.rest }), ...(q.note === undefined ? {} : { note: q.note }),
    };
    if (!Object.keys(patch).length) throw bad(tr('Укажите, что изменить'));
    const r = await ctx.whole<ShiftEdited>('POST', '/shifts/edit', { change: [{ id: q.shift, ...patch }] });
    return { edit: r.edit, changed: r.changed };
  },
});
registerOperation({
  id: 'schedule.remove', title: mark('Убрать смены'), about: mark('Убирает смены из графика. Пока не вызван schedule.publish, это черновик, и люди видят прежний график.'), scope: 'schedule', kind: 'write', words: mark('отменить смену удалить смену снять со смены cancel shift'),
  input: z.object({ shifts: z.array(z.guid()).min(1).max(1000).describe('id смен из schedule.get') }), example: { shifts: ['0199f1c0-0000-7000-8000-000000000000'] }, output: edited, trace: (out, q) => ({ shifts: q.shifts.length, edit: out.edit }), back: undoLine,
  run: async (q, ctx) => { const r = await ctx.whole<ShiftEdited>('POST', '/shifts/edit', { remove: q.shifts }); return { edit: r.edit, changed: r.changed }; },
});
registerOperation({
  id: 'schedule.copy', title: mark('Повторить неделю графика'), about: mark('Копирует смены недели на следующие недели: у тех, кто в ней работал, новые недели становятся такими же. Уволенным и в отпуск смены не ставятся. Получается черновик.'), scope: 'schedule', kind: 'write', words: mark('скопировать график на следующую неделю как на прошлой неделе продлить repeat copy week'),
  input: z.object({ from: day.describe('Любой день недели, которую копируем'), weeks: z.number().int().min(1).max(12).default(1).describe('На сколько следующих недель'), team }), example: { from: DAY, weeks: 2 },
  output: edited.extend({ skipped: z.number().describe('Сколько смен не поставлено: отпуск или человек больше не работает') }), trace: (out, q) => ({ from: q.from, weeks: q.weeks, edit: out.edit }), back: undoLine,
  run: async (q, ctx) => {
    const from = addDays(q.from, 1 - weekdayOf(q.from));
    const r = await ctx.whole<Edited>('POST', '/shifts/copy', { from, to: addDays(from, 7), weeks: q.weeks, teamId: q.team === undefined ? null : teamOf(await directory(ctx), q.team).id });
    return { edit: r.edit, changed: r.changed, skipped: r.skipped };
  },
});
registerOperation({
  id: 'schedule.undo', title: mark('Отменить правку графика'), about: mark('Возвращает черновик к виду до правки. Номер правки вернули schedule.plan, change, remove, copy или discard. Опубликованное так не отменить.'), scope: 'schedule', kind: 'write', words: mark('вернуть график как было undo'),
  input: z.object({ edit: z.guid().describe('Номер правки') }), example: { edit: '0199f1c0-0000-7000-8000-000000000000' }, output: edited, trace: (_out, q) => ({ edit: q.edit }), back: undoLine,
  run: async (q, ctx) => { const r = await ctx.whole<ShiftEdited>('POST', `/shifts/edits/${q.edit}/undo`); return { edit: r.edit, changed: r.changed }; },
});
const scoped = async (ctx: OperationContext, q: { from: string; to: string; team?: string }) => ({ from: q.from, to: q.to, teamId: q.team === undefined ? null : teamOf(await directory(ctx), q.team).id });
registerOperation({
  id: 'schedule.discard', title: mark('Убрать черновик графика'), about: mark('Стирает неопубликованные изменения за период: график снова такой, каким его видят люди.'), scope: 'schedule', kind: 'write', words: mark('сбросить изменения графика отказаться от черновика'),
  input: z.object({ ...period, team }), example: { from: DAY, to: END }, output: edited, trace: (out, q) => ({ from: q.from, to: q.to, edit: out.edit }), back: undoLine,
  run: async (q, ctx) => { const r = await ctx.whole<ShiftEdited>('POST', '/shifts/discard', await scoped(ctx, q)); return { edit: r.edit, changed: r.changed }; },
});
registerOperation({
  id: 'schedule.publish', title: mark('Опубликовать график смен'), about: mark('Черновик становится графиком. Каждый получает уведомление только о своих сменах, а задачи «только кто сейчас на смене» и сроки идут по новому графику.'), scope: 'schedule', kind: 'write', effect: 'outside', words: mark('отправить график людям сообщить о сменах утвердить расписание publish schedule'),
  input: z.object({ ...period, team }), example: { from: DAY, to: END }, output: z.object({ people: z.number().describe('Скольких людей коснулось'), shifts: z.number().describe('Сколько смен изменилось'), lost: z.number().optional().describe('Сколько записей клиентов осталось без сотрудника. Записи целы, ответственные получили уведомление') }), trace: (out, q) => ({ from: q.from, to: q.to, shifts: out.shifts }),
  back: () => tr('Опубликованное не снимается: люди уже получили уведомления. Поправьте график и опубликуйте снова'),
  run: async (q, ctx) => {
    const r = await ctx.whole<{ people: number; shifts: number; lost?: number }>('POST', '/shifts/publish', await scoped(ctx, q));
    if (!r.shifts) throw bad(tr('За этот период публиковать нечего: черновика нет'));
    return r;
  },
});

// ——— За себя ———

const askOut = z.object({
  id: z.string().describe('id просьбы для schedule.decide'), kind: z.enum(['swap', 'give', 'take']).describe('swap обмен, give отдаёт смену, take просит свободную'), status: z.enum(['peer', 'lead', 'done', 'declined', 'cancelled']).describe('peer ждёт коллегу, lead ждёт руководителя, done состоялось'),
  person: refSchema.describe('Кто просит'), to: refSchema.nullable().describe('С кем. null: любой, кто согласится'), shift: shiftOut.describe('О какой смене'), instead: shiftOut.nullable().describe('Какую смену взамен'), can: z.array(z.enum(['agree', 'approve', 'decline', 'cancel'])).describe('Что можно сделать'),
});
registerOperation({
  id: 'schedule.mine', title: mark('Мои смены'), about: mark('Смены того, от чьего имени работает ключ, свободные смены, которые он может взять, и просьбы об обмене.'), scope: 'schedule', kind: 'read', words: mark('когда я работаю моя смена завтра свободные смены my shifts'),
  input: z.object(period), example: { from: DAY, to: END },
  output: z.object({ shifts: z.array(shiftOut).describe('Мои смены'), free: z.array(shiftOut.extend({ block: z.string().nullable().describe('Почему взять нельзя. null: можно') })).describe('Свободные смены'), asks: z.array(askOut).describe('Просьбы: мои и ко мне'), cannot: z.array(z.string()).describe('Дни, которые я отметил «не могу»') }),
  run: async (q, ctx) => {
    const [d, m] = [await directory(ctx), await ctx.whole<MyShifts>('GET', `/shifts/mine?from=${q.from}&to=${q.to}`)];
    return {
      shifts: m.shifts.map((s) => toOut(s, d, m.kinds)), free: m.free.map((s) => ({ ...toOut(s, d, m.kinds), block: s.block })), cannot: Object.keys(m.cant),
      asks: m.asks.map((a) => ({ id: a.id, kind: a.kind, status: a.status, person: refTo(d.users, a.userId) ?? { id: a.userId, name: '' }, to: refTo(d.users, a.toUserId), shift: toOut(a.shift, d, m.kinds), instead: a.toShift && toOut(a.toShift, d, m.kinds), can: a.can })),
    };
  },
});
registerOperation({
  id: 'schedule.take', title: mark('Взять свободную смену'), about: mark('Свободная смена становится сменой того, от чьего имени работает ключ. Если в компании такие смены раздаёт руководитель, это просьба к нему. Другому человеку смену ставит schedule.change.'), scope: 'schedule', kind: 'write', words: mark('записаться на смену выйти дополнительно take open shift'),
  input: z.object({ shift: z.guid().describe('id свободной смены из schedule.mine') }), example: { shift: '0199f1c0-0000-7000-8000-000000000000' }, output: z.object({ asked: z.boolean().describe('true: ждёт решения руководителя') }), trace: (out, q) => ({ shift: q.shift, asked: out.asked }),
  run: (q, ctx) => ctx.whole<{ asked: boolean }>('POST', `/shifts/${q.shift}/take`),
});
registerOperation({
  id: 'schedule.swap', title: mark('Поменяться сменой или отдать её'), about: mark('Просит коллегу взять мою смену или поменяться. График изменится, когда коллега согласится и руководитель подтвердит, если в компании нужно его решение.'), scope: 'schedule', kind: 'write', words: mark('обмен сменами отдать смену подмена не могу выйти найти замену swap shift'),
  input: z.object({ shift: z.guid().describe('id моей смены'), instead: z.guid().optional().describe('id смены коллеги, на которую меняюсь. Без неё смену отдаю'), to: who.optional().describe('Кому отдаю: имя или id. Пусто: любому, кто согласится'), note: z.string().max(300).default('').describe('Пояснение') }),
  example: { shift: '0199f1c0-0000-7000-8000-000000000000', to: 'Анна' }, output: z.object({ ask: z.string().describe('id просьбы') }), trace: (out, q) => ({ shift: q.shift, ask: out.ask }), back: (out) => tr('Отозвать просьбу: run schedule.decide с ask: "{id}" и act: "cancel"', { id: out.ask }),
  run: async (q, ctx) => {
    const today = companyToday();
    const to = q.to === undefined ? null : choose((await ctx.whole<MyShifts>('GET', `/shifts/mine?from=${today}&to=${today}`)).mates, q.to, tr('Коллеги «{name}» с такой же работой нет', { name: q.to })).id;
    return { ask: (await ctx.whole<{ id: string }>('POST', `/shifts/${q.shift}/ask`, { toUserId: to, toShiftId: q.instead ?? null, note: q.note })).id };
  },
});
registerOperation({
  id: 'schedule.decide', title: mark('Решить просьбу о смене'), about: mark('approve подтверждает обмен как руководитель, и смены меняются; agree соглашается за себя; decline отклоняет; cancel отзывает свою просьбу. Просьбы показывают schedule.get и schedule.mine.'), scope: 'schedule', kind: 'write', effect: 'outside', words: mark('подтвердить обмен сменами отклонить обмен согласовать подмену approve swap'),
  input: z.object({ ask: z.guid().describe('id просьбы'), act: z.enum(['agree', 'approve', 'decline', 'cancel']).describe('Что сделать'), answer: z.string().trim().max(300).default('').describe('Пояснение: его увидит тот, кто просил') }),
  example: { ask: '0199f1c0-0000-7000-8000-000000000000', act: 'approve' }, output: z.object({ ok: z.boolean().describe('Готово') }), trace: (_out, q) => ({ ask: q.ask, act: q.act }),
  run: async (q, ctx) => { await ctx.whole('POST', `/shifts/asks/${q.ask}/${q.act}`, { answer: q.answer }); return { ok: true }; },
});
registerOperation({
  id: 'schedule.wish', title: mark('Отметить «не могу в этот день»'), about: mark('Тот, кто ведёт график, увидит, что в этот день человека лучше не ставить. Только за того, от чьего имени работает ключ. Уже поставленная смена от этого не исчезает.'), scope: 'schedule', kind: 'write', words: mark('пожелание к графику не смогу работать unavailable day off request'),
  input: z.object({ day: day.describe('День'), on: z.boolean().default(true).describe('false: снова могу'), note: z.string().max(200).default('').describe('Почему, если хочется сказать') }), example: { day: DAY }, output: z.object({ ok: z.boolean().describe('Готово') }), trace: (_out, q) => ({ day: q.day, on: q.on }),
  back: (_out, q) => tr('Вернуть: write schedule.wish с day: "{day}" и on: {on}', { day: q.day, on: String(!q.on) }),
  run: async (q, ctx) => { await ctx.whole('POST', '/shifts/wishes', q); return { ok: true }; },
});
registerOperation({
  id: 'schedule.duty', title: mark('Кто сейчас на смене'), about: mark('Люди, которые работают прямо сейчас: по кнопке «Начать смену», а где её нет, по графику. Кому это видно, решают правила графика.'), scope: 'schedule', kind: 'read', words: mark('кто работает сейчас кто на месте дежурный who is on shift now'),
  input: z.object({}), example: {},
  output: z.object({ people: z.array(refSchema.extend({ team: refSchema.nullable().describe('Команда'), roles: z.array(z.string()).describe('Роли'), until: time.nullable().describe('Конец смены по графику'), resting: z.boolean().describe('На перерыве. Видно тому, кому открыто рабочее время этого человека') })).describe('Кто на смене') }),
  run: async (_q, ctx) => {
    const [d, r] = [await directory(ctx), await ctx.whole<OnShiftNow>('GET', '/shifts/now')];
    return { people: r.people.map((p) => ({ id: p.id, name: p.name, team: refTo(d.teams, p.teamId), roles: p.roleIds.flatMap((x) => refTo(d.roles, x)?.name ?? []), until: p.until, resting: p.resting })) };
  },
});
