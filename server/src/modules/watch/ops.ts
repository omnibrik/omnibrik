// «Присмотр» для программ и ИИ-агента. Причины и числа те же, что на экране: их считает одно и то же место.
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import { STEP_WHY, WHY, WHY_IDS, type RemindReply, type StepWhy, type Why } from '@crm/shared/watch';
import { config } from '../../config.ts';
import { AppError, forbidden, missing } from '../../core/errors.ts';
import { registerOperation, type OperationContext } from '../../core/operations.ts';
import { findProcess, ref, refSchema, time, whoIs } from '../api/names.ts';
import { fromStrangers } from '../api/ops/strangers.ts';
import { watchPeople } from './people.ts';
import { sightOf } from './rules.ts';
import { stepProblems } from './steps.ts';
import { openCount, stuckHolders, stuckList, watchProcesses } from './view.ts';

const hours = (minutes: number) => Math.round(minutes / 6) / 10;
const whys = () => WHY_IDS.map((k) => `${k}: ${tr(WHY[k]).toLowerCase()}`).join(', ');
const STEP_IDS = Object.keys(STEP_WHY) as [StepWhy, ...StepWhy[]];
const requestUrl = (id: string) => `${config.publicUrl}/requests/${id}`;
const processInput = z.string().min(1).max(200).optional().describe('Процесс: название или id. Без него: все, за которыми следит тот, от чьего имени работает ключ');

registerOperation({
  id: 'requests.stuck', title: mark('Где застряло'),
  about: mark('Заявки, которые остановились ошибкой, просрочены, стоят дольше обычного, много раз возвращались на доработку или по которым исполнитель сообщил, что не получается. И шаги, на которых за неделю необычно много возвратов, ошибок или просрочек: там дело в самом процессе. То же, что в разделе «Присмотр».'),
  scope: 'processes', kind: 'read', words: mark('застряло зависло не двигается просрочено проблемы присмотр тормозит где узкое место stuck bottleneck overdue'),
  input: z.object({ process: processInput, why: z.enum(WHY_IDS as [Why, ...Why[]]).optional().describe(later(() => tr('Только с этой причиной. {list}', { list: whys() }))), limit: z.number().int().min(1).max(50).default(20).describe('Сколько заявок показать, до 50') }), example: { limit: 10 },
  output: z.object({
    total: z.number().describe('Сколько всего застряло'), open: z.number().describe('Сколько заявок сейчас открыто'),
    items: z.array(z.object({
      id: z.string().describe('id заявки'), no: z.number().describe('Номер'), title: z.string().describe('Название'), url: z.string().describe('Адрес в CRM'), process: refSchema.describe('Процесс'), step: z.string().describe('На каком шаге'), person: z.string().describe('Кто держит. Пусто: никто не взял или шаг выполняет система'),
      task: z.string().nullable().describe('id открытой задачи: для tasks.remind и tasks.pass'), why: z.enum(WHY_IDS as [Why, ...Why[]]).describe(later(() => tr('Главная причина. {list}', { list: whys() }))), details: z.string().describe('Причина словами'), also: z.array(z.string()).describe('Остальные причины'),
      since: time.describe('С какого времени стоит'), hours: z.number().describe('Сколько рабочих часов стоит'), usual: z.number().nullable().describe('Сколько рабочих часов этот шаг занимает обычно. null: ещё не известно'), dueAt: time.nullable().describe('Срок'),
    })).describe('Застрявшие заявки, самое важное сверху'),
    steps: z.array(z.object({ process: refSchema.describe('Процесс'), step: z.string().describe('Шаг'), why: z.enum(STEP_IDS).describe('step_returns возвраты, step_errors ошибки, step_late просрочки'), details: z.string().describe('Что не так, словами'), bad: z.number().describe('Сколько таких заявок за неделю'), all: z.number().describe('Сколько всего прошло'), usual: z.number().nullable().describe('Обычная доля, проценты') })).describe('Шаги, которые идут хуже обычного: исправлять нужно процесс, а не торопить людей'),
    people: z.array(z.object({ person: z.string().describe('Кто'), count: z.number().describe('Сколько застрявших держит') })).describe('У кого сколько'),
  }),
  async run(q, ctx) {
    const process = q.process ? (await findProcess(ctx, q.process)).id : undefined;
    const r = await stuckList(ctx.sql, ctx.user, { process, why: q.why, limit: q.limit, offset: 0 });
    if (await fromStrangers(ctx.sql, { requests: r.items.map((x) => x.requestId) })) ctx.foreign();
    const names = await whoIs(ctx, r.items.flatMap((x) => x.tasks.map((t) => t.userId)));
    const problems = (await stepProblems(ctx.sql, await sightOf(ctx.sql, ctx.user), process)).filter((s) => ctx.may('processes', s.processId, 'read'));
    const titles = await processNames(ctx, [...r.items, ...problems].map((x) => x.processId));
    return {
      total: r.total, open: await openCount(ctx.sql, ctx.user, process),
      items: r.items.map((x) => ({
        id: x.requestId, no: x.no, title: x.title, url: requestUrl(x.requestId), process: ref(titles, x.processId)!, step: x.step, person: x.tasks.map((t) => t.external ?? names.get(t.userId ?? '') ?? '').filter(Boolean).join(', '), task: x.tasks.find((t) => !t.external)?.id ?? null,
        why: x.why, details: x.text, also: x.more, since: x.since, hours: hours(x.minutes), usual: x.usual === null ? null : hours(x.usual), dueAt: x.tasks.map((t) => t.dueAt).filter((d) => d !== null).sort()[0] ?? null,
      })),
      steps: problems.map((s) => ({ process: ref(titles, s.processId)!, step: s.step, why: s.why, details: s.text, bad: s.bad, all: s.all, usual: s.usual })),
      people: (await stuckHolders(ctx.sql, ctx.user, process)).map((p) => ({ person: p.name, count: Number(p.n) })),
    };
  },
});
const processNames = async (ctx: OperationContext, ids: string[]) => new Map((await ctx.sql<{ id: string; name: string }[]>`select id, name from processes where id = any(${[...new Set(ids)]}::uuid[])`).map((p) => [p.id, p.name]));

registerOperation({
  id: 'processes.health', title: mark('Как идут процессы'), about: mark('По каждому процессу: сколько заявок в работе, застряло, просрочено, остановилось ошибкой, вернули за неделю, сколько времени занимает заявка сейчас и обычно и какой шаг самый проблемный. Подробности: requests.stuck.'), scope: 'processes', kind: 'read',
  words: mark('состояние процессов здоровье сводка как дела присмотр health overview'), input: z.object({}), example: {},
  output: z.object({
    items: z.array(z.object({
      process: refSchema.describe('Процесс'), open: z.number().describe('В работе'), stuck: z.number().describe('Стоят дольше обычного или не получается'), late: z.number().describe('Просрочены'), failed: z.number().describe('Остановлены ошибкой'), returned: z.number().describe('Возвращали на доработку за последние 7 дней'),
      hours: z.number().nullable().describe('Сколько рабочих часов занимает заявка за последние 7 дней, середина. null: законченных мало'), usual: z.number().nullable().describe('То же за четыре недели до этого'), worst: z.string().nullable().describe('Самый проблемный шаг и почему'),
    })).describe('Процессы, сначала те, где проблем больше'),
  }),
  run: async (_q, ctx) => {
    const { items } = await watchProcesses(ctx.sql, ctx.user);
    return {
      items: items.filter((p) => ctx.may('processes', p.id, 'read')).map((p) => ({
        process: { id: p.id, name: p.name }, open: p.open, stuck: p.stuck, late: p.late, failed: p.failed, returned: p.returned, hours: p.time.now === null ? null : hours(p.time.now), usual: p.time.usual === null ? null : hours(p.time.usual), worst: p.worst?.text ?? null,
      })),
    };
  },
});

registerOperation({
  id: 'people.busy', title: mark('Кто над чем работает'), about: mark('Открытые задачи каждого человека, на каком он остановился, когда последний раз что-то делал, сколько закрыл сегодня и за неделю и у кого пусто. Руководителю видны его команды, ответственному за процесс только работа в этом процессе. Кроме заявок ключу нужно разрешение «Сотрудники».'), scope: 'processes', kind: 'read',
  words: mark('кто чем занят загрузка нагрузка свободен простаивает над чем работает на чём остановился workload idle busy'), input: z.object({ team: z.string().max(200).optional().describe('Часть названия команды. Без неё: все') }), example: {},
  output: z.object({
    people: z.array(refSchema.extend({
      team: refSchema.nullable().describe('Команда'), away: z.boolean().describe('В отпуске'), lastAt: time.nullable().describe('Последнее дело в заявках. null: за неделю дел не было или администратор это скрыл'), today: z.number().nullable().describe('Закрыто задач сегодня. null: администратор это скрыл'), week: z.number().nullable().describe('Закрыто за 7 дней. null: то же'), open: z.number().describe('Сколько задач открыто'), hidden: z.number().describe('Ещё задач в заявках, которые вам не открыты'),
      tasks: z.array(z.object({ id: z.string().describe('id задачи: для tasks.remind и tasks.pass'), title: z.string().describe('Что делает'), request: z.string().describe('id заявки'), since: time.describe('С какого времени'), dueAt: time.nullable().describe('Срок'), late: z.boolean().describe('Просрочена'), blocked: z.string().nullable().describe('Почему не получается'), draftAt: time.nullable().describe('Когда последний раз правил черновик. null: черновика нет или администратор решил о нём не говорить') })).describe('Открытые задачи, до 30, сначала срочные. Пусто: человек свободен'),
    })).describe('Люди'),
  }),
  run: async (q, ctx) => {
    if (!ctx.may('people', '*', 'read')) throw forbidden(tr('Чтобы видеть занятость людей, ключу нужно ещё разрешение «Сотрудники»'));
    const { people } = await watchPeople(ctx.sql, ctx.user);
    const names = await whoIs(ctx, people.map((p) => p.teamId));
    const wanted = q.team?.trim().toLowerCase();
    const shown = people.filter((p) => !wanted || (names.get(p.teamId ?? '') ?? '').toLowerCase().includes(wanted));
    if (await fromStrangers(ctx.sql, { requests: shown.flatMap((p) => p.tasks.map((t) => t.requestId)) })) ctx.foreign();
    return {
      people: shown.map((p) => ({
        id: p.id, name: p.name, team: ref(names, p.teamId), away: p.away, lastAt: p.lastAt, today: p.today, week: p.week, open: p.open, hidden: p.hidden,
        tasks: p.tasks.map((t) => ({ id: t.id, title: t.title, request: t.requestId, since: t.since, dueAt: t.dueAt, late: t.late, blocked: t.blocked?.note ?? null, draftAt: t.draftAt })),
      })),
    };
  },
});

registerOperation({
  id: 'tasks.remind', title: mark('Напомнить о задаче'), about: mark('Отправляет исполнителю уведомление, а если задачу никто не взял, то всем, кто может её взять. Чаще, чем разрешено в настройках «Присмотра» (обычно раз в час), об одной задаче не напомнить. Кому это можно, решают там же.'), scope: 'processes', kind: 'write',
  words: mark('поторопить пнуть подтолкнуть напоминание исполнителю remind nudge'), input: z.object({ tasks: z.array(z.guid()).min(1).max(50).describe('id задач: поле task из requests.stuck или tasks из people.busy'), note: z.string().trim().max(500).default('').describe('Что добавить от себя') }),
  example: { tasks: ['0199f1c0-0000-7000-8000-000000000000'], note: 'Клиент ждёт ответа' },
  output: z.object({ done: z.array(z.string()).describe('О каких задачах напомнили'), failed: z.array(z.object({ id: z.string().describe('id задачи'), message: z.string().describe('Почему не вышло') })).describe('О каких не вышло') }), trace: (out) => ({ tasks: out.done }),
  run: async (q, ctx) => {
    const known = await ctx.sql<{ id: string; process_id: string }[]>`select t.id, r.process_id from tasks t join requests r on r.id = t.request_id where t.id = any(${q.tasks}::uuid[])`;
    for (const id of q.tasks) {
      const t = known.find((x) => x.id === id);
      if (!t || !ctx.may('processes', t.process_id, 'read')) throw missing(tr('Задачи {id} нет, или она не открыта этому ключу', { id }));
      ctx.need('processes', t.process_id);
    }
    const r = await ctx.call<RemindReply>('POST', '/watch/remind', { tasks: q.tasks, note: q.note });
    if (!r.done.length) throw new AppError(409, 'conflict', r.failed[0].message);
    return r;
  },
});
