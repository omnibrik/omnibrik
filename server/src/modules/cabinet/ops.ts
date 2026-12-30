// Учёт времени для ключей API и ИИ-агента: табель, одобрение, исправления, смена. Всё это данные о людях и основа зарплаты, поэтому разрешение отдельное.
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import type { Directory } from '@crm/shared/directory';
import { clockText, decimalHours, type FixValue, type SheetPerson, type SheetReply, type ShiftView, type TimeNow, type WorkReply } from '@crm/shared/worktime';
import { coverRoutes } from '../../core/coverage.ts';
import { bad } from '../../core/errors.ts';
import { ChoiceError, registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { choose, isUuid, refSchema, time, whoIs } from '../api/names.ts';
import { zoned } from '../engine/time.ts';

const FACE = mark('Своё фото человек ставит и убирает только сам.');
const NOTICES = mark('О чём получать уведомления, человек выбирает сам: иначе агент мог бы скрыть от него свои действия.');
coverRoutes(
  [{ part: 'cabinet' }, 'PUT /settings/cabinet'], [{ part: 'worktime' }, 'PUT /settings/time'], [{ op: 'rows.update' }, 'PUT /cabinet/fields'],
  [{ human: FACE }, 'POST /cabinet/photo', 'DELETE /cabinet/photo'], [{ human: NOTICES }, 'PUT /cabinet/notices'],
  [{ op: 'worktime.approve' }, 'POST /time/approve'], [{ op: 'worktime.fix' }, 'POST /time/fixes'], [{ op: 'worktime.decide' }, 'POST /time/fixes/:id/approve', 'POST /time/fixes/:id/decline', 'POST /time/fixes/:id/cancel'],
  [{ op: 'worktime.shift' }, 'POST /time/shift'], [{ op: 'worktime.erase' }, 'POST /settings/time/erase'],
  [{ none: 'Отметки активности ставит сама вкладка браузера, пока человек в ней работает' }, 'POST /time/marks'], [{ none: 'Личная отметка на экране: человек прочитал, что записывает учёт времени' }, 'POST /time/known'],
);

registerScope({ id: 'worktime', name: mark('Табель'), about: mark('Кто сколько часов отработал по дням, одобрение и исправления. Это данные о людях, поэтому разрешение отдельное'), caps: { read: ['time'] } });
const hours = (what: string) => z.number().describe(later(() => tr('{what}, в долях часа', { what: tr(what) })));
const day = z.iso.date();
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const DAY = '2026-12-01';
const value = z.object({ hours: hours(mark('Отработано')), from: z.string().nullable().describe('Начало смены'), to: z.string().nullable().describe('Конец смены'), rest: z.number().nullable().describe('Перерыв, минут') });
const valueOf = (v: FixValue): z.infer<typeof value> => ({ hours: decimalHours(v.minutes), from: v.from ?? null, to: v.to ?? null, rest: v.rest ?? null });

registerOperation({
  id: 'worktime.sheet', title: mark('Табель за период'), about: mark('Часы каждого сотрудника по дням: отработано, одобрено, ждёт одобрения, и просьбы исправить время. Видны люди, чьё время открыто тому, от чьего имени работает ключ. Для зарплаты берите approved.'), scope: 'worktime', kind: 'read',
  words: mark('сколько часов отработал рабочее время смены просьбы исправить время'),
  input: z.object({ from: day.describe('С какого дня, ГГГГ-ММ-ДД'), to: day.describe('По какой день включительно, не больше 62 дней') }), example: { from: DAY, to: '2026-12-31' },
  output: z.object({
    people: z.array(refSchema.extend({
      team: refSchema.nullable().describe('Команда'), hours: hours(mark('Отработано')), approved: hours(mark('Из них одобрено')), waiting: hours(mark('Ждёт одобрения')),
      days: z.array(z.object({ day: z.string().describe('День'), hours: hours(mark('Отработано')), state: z.enum(['approved', 'waiting', 'open', 'today', 'empty']).describe('approved одобрен, waiting ждёт руководителя, open смена не закончена, today день ещё идёт, empty пусто') })).describe('Дни, в которые было время'),
    })).describe('Сотрудники'),
    fixes: z.array(z.object({ id: z.string().describe('id просьбы для worktime.decide'), person: refSchema.describe('Кто просит'), day: z.string().describe('День'), before: value.describe('Было'), after: value.describe('Просит поставить'), reason: z.string().describe('Причина') })).describe('Просьбы исправить время, которые ждут решения'),
  }),
  run: async (q, ctx) => {
    const r = await ctx.call<SheetReply>('GET', `/time/sheet?from=${q.from}&to=${q.to}`);
    const { teams } = await ctx.call<Directory>('GET', '/directory');
    const waiting = r.fixes.filter((f) => f.status === 'waiting');
    const names = await whoIs(ctx, waiting.map((f) => f.userId));
    return {
      people: r.people.map((p) => ({
        id: p.id, name: p.name, team: teams.filter((t) => t.id === p.teamId).map((t) => ({ id: t.id, name: t.name }))[0] ?? null,
        hours: decimalHours(p.totals.minutes), approved: decimalHours(p.totals.approved), waiting: decimalHours(p.totals.waiting), days: p.days.filter((d) => d.minutes > 0).map((d) => ({ day: d.day, hours: decimalHours(d.minutes), state: d.state })),
      })),
      fixes: waiting.map((f) => ({ id: f.id, person: { id: f.userId, name: names.get(f.userId) ?? '' }, day: f.day, before: valueOf(f.before), after: valueOf(f.after), reason: f.reason })),
    };
  },
});

// Раздел «Табель» уже проверен, а чьё время можно менять, решают роли самого человека: администратор или руководитель команды.
const sheet = (ctx: OperationContext, from: string, to: string) => ctx.whole<SheetReply>('GET', `/time/sheet?from=${from}&to=${to}`);
const pick = (list: SheetPerson[], wanted: string): SheetPerson => choose(list, wanted, tr('Сотрудника «{name}» нет, или его время вам не открыто', { name: wanted }));

registerOperation({
  id: 'worktime.approve', title: mark('Одобрить время'), about: mark('Одобряет отработанные часы за период: всех, чьим временем вы управляете, или только названных. Одобренное попадает в зарплату. Незаконченные дни и дни, где сотрудник просит исправление, пропускаются.'), scope: 'worktime', kind: 'write', effect: 'money',
  words: mark('утвердить часы табель за неделю за месяц подтвердить рабочее время approve timesheet hours'),
  input: z.object({ from: day.describe('С какого дня, ГГГГ-ММ-ДД'), to: day.describe('По какой день включительно, не больше 62 дней'), people: z.array(z.string().min(1).max(200)).max(200).default([]).describe('Только эти сотрудники: имена или id. Пусто: все'), team: z.string().max(200).optional().describe('Только эта команда вместе с вложенными: название или id') }),
  example: { from: DAY, to: '2026-12-07' },
  output: z.object({
    days: z.number().describe('Сколько дней одобрено'), people: z.array(refSchema.extend({ hours: hours(mark('Одобрено сейчас')) })).describe('Чьё время одобрено'),
    skipped: z.array(z.object({ person: refSchema.describe('Сотрудник'), day: z.string().describe('День'), why: z.string().describe('Почему пропущен') })).describe('Что одобрить не получилось'),
  }),
  trace: (out, q) => ({ from: q.from, to: q.to, days: out.days, users: out.people.map((p) => p.id) }), back: () => tr('Одобрение не снимается. Если часы неверные, поправьте день: write worktime.fix'),
  run: async (q, ctx) => {
    const team = q.team === undefined ? null : choose((await ctx.whole<Directory>('GET', '/directory')).teams, q.team, tr('Команды «{name}» нет', { name: q.team }));
    const all = (team ? await ctx.whole<SheetReply>('GET', `/time/sheet?from=${q.from}&to=${q.to}&team=${team.id}`) : await sheet(ctx, q.from, q.to)).people;
    const chosen = q.people.length ? [...new Set(q.people.map((x) => pick(all, x)))] : all.filter((p) => p.manage);
    // Названного поимённо не пропускаем молча: маршрут скажет, если его время этому человеку не открыто.
    const items = chosen.flatMap((p) => p.days.filter((d) => d.minutes > 0 && d.state !== 'approved').map((d) => ({ userId: p.id, day: d.day, minutes: d.minutes })));
    if (!items.length) throw bad(tr('За этот период одобрять нечего'));
    const r = await ctx.whole<{ done: number; skipped: { userId: string; day: string; why: string }[] }>('POST', '/time/approve', { items });
    const missed = new Set(r.skipped.map((x) => `${x.userId}:${x.day}`));
    const done = Map.groupBy(items.filter((x) => !missed.has(`${x.userId}:${x.day}`)), (x) => x.userId);
    const nameOf = (id: string) => chosen.find((p) => p.id === id)!.name;
    return { days: r.done, people: [...done].map(([id, list]) => ({ id, name: nameOf(id), hours: decimalHours(list.reduce((s, x) => s + x.minutes, 0)) })), skipped: r.skipped.map((x) => ({ person: { id: x.userId, name: nameOf(x.userId) }, day: x.day, why: x.why })) };
  },
});

registerOperation({
  id: 'worktime.fix', title: mark('Исправить рабочее время'), about: mark('Меняет часы сотрудника за день. Чужое время меняется сразу, попадает в зарплату и человек об этом узнаёт, а своё человек только просит исправить: решает руководитель. Там, где отмечают смены, нужны from и to, иначе hours.'), scope: 'worktime', kind: 'write',
  words: mark('внести правку за сотрудника забыл отметить смену поправить часы табель correct hours shift'),
  input: z.object({
    person: z.string().min(1).max(200).optional().describe('Сотрудник: имя или id. Без него своё время'), day: day.describe('День, ГГГГ-ММ-ДД. Этот или прошлый месяц'), hours: z.number().min(0).max(24).optional().describe('Сколько часов отработано'),
    from: clock.optional().describe('Начало смены, ЧЧ:ММ'), to: clock.optional().describe('Конец смены, ЧЧ:ММ'), rest: z.number().int().min(0).max(1440).default(0).describe('Перерыв, минут'),
    shift: z.string().max(60).optional().describe('Какую смену изменить: id или new, чтобы добавить ещё одну. Нужно, только если в этот день смен несколько'), reason: z.string().trim().min(1).max(500).describe('Почему меняем. Сотрудник это увидит'),
  }),
  example: { person: 'Анна', day: DAY, from: '09:00', to: '18:00', rest: 60, reason: 'Забыла отметить смену' },
  output: z.object({ id: z.string().describe('id исправления'), person: refSchema.describe('Чьё время'), waiting: z.boolean().describe('true: это просьба, её решит руководитель'), before: value.describe('Как было за день') }),
  trace: (out, q) => ({ user: out.person.id, day: q.day, fix: out.id }),
  back: (out, q) => (out.waiting ? tr('Отозвать просьбу: write worktime.decide с fix: "{id}" и act: "cancel"', { id: out.id })
    : q.shift === 'new' || (q.from && !out.before.from) ? null
      : tr('Вернуть как было: write worktime.fix с input {input}', { input: JSON.stringify({ person: out.person.id, day: q.day, ...(out.before.from ? { from: out.before.from, to: out.before.to, rest: out.before.rest ?? 0 } : { hours: out.before.hours }), reason: q.reason }) })),
  run: async (q, ctx) => {
    const mine = q.person === undefined || q.person === ctx.user.id;
    const p = mine ? { id: ctx.user.id, name: ctx.user.name } : isUuid(q.person) ? { id: q.person, name: '' } : pick((await sheet(ctx, q.day, q.day)).people, q.person!);
    const { user, days, timezone } = await ctx.whole<WorkReply>('GET', `/time/people/${p.id}?from=${q.day}&to=${q.day}`);
    const at = (iso: string) => clockText(Math.floor(zoned(new Date(iso), timezone).minutes)).padStart(5, '0');
    const shifts = days[0].shifts.filter((s) => s.to);
    const choices = (list: ShiftView[]) => list.map((s) => ({ id: s.id, name: `${at(s.from)}–${at(s.to!)}` }));
    if (q.from && !q.shift && shifts.length > 1) throw new ChoiceError(tr('В этот день смен несколько. Укажите shift'), choices(shifts));
    const old = !q.from || q.shift === 'new' ? undefined : q.shift ? shifts.find((s) => s.id === q.shift) : shifts[0];
    if (q.shift && q.shift !== 'new' && !old) throw new ChoiceError(tr('Такой смены в этот день нет'), choices(shifts));
    if (p.id !== ctx.user.id) ctx.effect('money');
    const r = await ctx.whole<{ id: string; waiting: boolean }>('POST', '/time/fixes', {
      userId: p.id, day: q.day, rest: q.rest, reason: q.reason, ...(q.from ? { from: q.from, to: q.to, shiftId: old?.id ?? null } : {}), ...(q.hours === undefined ? {} : { minutes: Math.round(q.hours * 60) }),
    });
    return { ...r, person: { id: p.id, name: user.name }, before: { hours: decimalHours(days[0].minutes), from: old ? at(old.from) : null, to: old ? at(old.to!) : null, rest: old?.rest ?? null } };
  },
});
registerOperation({
  id: 'worktime.decide', title: mark('Решить просьбу об исправлении времени'), about: mark('approve принимает исправление, и новые часы попадают в зарплату; decline отклоняет, причина обязательна; cancel отзывает свою просьбу. Просьбы показывает worktime.sheet.'), scope: 'worktime', kind: 'write',
  words: mark('принять отклонить заявку на правку табель отменить просьбу approve decline correction'),
  input: z.object({ fix: z.guid().describe('id просьбы из worktime.sheet'), act: z.enum(['approve', 'decline', 'cancel']).describe('Что сделать'), answer: z.string().trim().max(500).optional().describe('Причина отказа, её увидит сотрудник') }),
  example: { fix: '0199f1c0-0000-7000-8000-000000000000', act: 'approve' }, output: z.object({ ok: z.boolean().describe('Готово') }), trace: (_out, q) => ({ fix: q.fix, act: q.act }),
  run: async (q, ctx) => {
    if (q.act === 'decline' && !q.answer) throw bad(tr('Напишите в answer, почему отказано'));
    if (q.act === 'approve') ctx.effect('money');
    await ctx.whole('POST', `/time/fixes/${q.fix}/${q.act}`, q.act === 'decline' ? { answer: q.answer } : {});
    return { ok: true };
  },
});

registerOperation({
  id: 'worktime.shift', title: mark('Отметить свою смену'), about: mark('Начать смену, уйти на перерыв, вернуться или закончить. Только за того, от чьего имени работает ключ: чужую смену меняет worktime.fix.'), scope: 'worktime', kind: 'write',
  words: mark('начать рабочий день закончить смену перерыв пришёл ушёл отметиться clock in out'),
  input: z.object({ act: z.enum(['start', 'pause', 'resume', 'end']).describe('start начать, pause перерыв, resume вернуться с перерыва, end закончить') }), example: { act: 'start' },
  output: z.object({ from: time.nullable().describe('Когда началась смена, которая идёт. null: смена закончена'), resting: z.boolean().describe('Сейчас перерыв') }), trace: (_out, q) => ({ act: q.act }),
  run: async (q, ctx) => {
    await ctx.whole('POST', '/time/shift', q);
    const { shift } = await ctx.whole<TimeNow>('GET', '/time/now');
    return { from: shift?.from ?? null, resting: !!shift?.breaks.some((b) => !b.to) };
  },
});
registerOperation({
  id: 'worktime.erase', title: mark('Стереть отметки активности'), about: mark('Удаляет насовсем все записи о том, когда люди были активны в системе. Смены и одобренные часы остаются. Сначала учёт активности выключают в настройке, раздел worktime.'), scope: 'worktime', kind: 'remove', effect: 'forever',
  words: mark('удалить историю активности сотрудников очистить учёт времени erase activity'),
  input: z.object({}), example: {}, output: z.object({ ok: z.boolean().describe('Готово') }), back: () => tr('Отметки стёрты насовсем'),
  run: async (_q, ctx) => {
    await ctx.whole('POST', '/settings/time/erase');
    return { ok: true };
  },
});
