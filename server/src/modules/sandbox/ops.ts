// Пробная копия для ключей и ИИ-агента. Из рабочей системы копию создают и сравнивают. Подключение, которому открыта только она, внутри видит то же самое, кроме управления самой копией.
// Внедряет агент обычным apply_config: проверки, вопросы человеку и откат там уже есть, второго пути в обход них нет.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { EXITS, type CopyCompare, type CopyInside, type CopyState, type ExitView } from '@crm/shared/sandbox';
import { config } from '../../config.ts';
import { conflict, forbidden } from '../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { time } from '../api/names.ts';
import { docFrom, needMove } from './compare.ts';
import { loadCopy } from './store.ts';

registerScope({
  id: 'sandbox', name: mark('Пробная копия'), about: mark('Создать копию системы, проверить в ней изменения и сравнить её с рабочей. Клиентам и в чужие сервисы из копии ничего не уходит'), levels: ['none', 'read', 'write', 'remove'],
  caps: { read: ['sandbox'], write: ['sandbox'] },
});
/** Одни и те же адреса: в рабочей системе они ведут в копию, а в самой копии отвечают сразу. */
const at = config.sandbox ? '/sandbox' : '/copy';
const done = z.object({ ok: z.boolean().describe('Сделано') });
const rowKinds = z.enum(['none', 'example', 'real']);

// ——— Создать и сравнить: только из рабочей системы ———

if (!config.sandbox) {
  const state = z.object({
    status: z.enum(['none', 'making', 'ready', 'broken']).describe('none: копии нет; making: создаётся; ready: готова; broken: создать не вышло'), stage: z.string().nullable().describe('Чем занята'), error: z.string().nullable().describe('Почему не вышло'),
    madeAt: time.nullable().describe('Когда создана'), madeBy: z.string().nullable().describe('Кто создал'), notes: z.array(z.string()).describe('Что в копии не так, как в рабочей системе'),
  });
  const view = ({ status, stage, error, madeAt, madeBy, notes }: CopyState) => ({ status, stage, error, madeAt, madeBy, notes });
  registerOperation({
    id: 'sandbox.state', title: mark('Есть ли пробная копия'), about: mark('Готова ли копия, кто и когда её создал, что в ней не так, как в рабочей системе.'), scope: 'sandbox', kind: 'read', words: mark('песочница тест проверка копия системы sandbox staging'),
    input: z.object({}), example: {}, output: state, run: async (_q, ctx) => view(await ctx.call<CopyState>('GET', '/copy')),
  });
  registerOperation({
    id: 'sandbox.create', title: mark('Создать пробную копию'), about: mark('Отдельная копия всей настройки, где можно пробовать что угодно. Создаётся около минуты: ход показывает sandbox.state. Если копия уже есть, вернёт ошибку. Работать внутри копии может подключение с отметкой «Только пробная копия», его создаёт человек.'),
    scope: 'sandbox', kind: 'write', own: true, words: mark('песочница тест попробовать безопасно sandbox staging'),
    input: z.object({ rows: rowKinds.default('example').describe('Строки баз. none: пустые; example: вымышленные; real: настоящие, в которых заменены имена, телефоны, почта и тексты'), limit: z.number().int().min(1).max(1000).default(20).describe('Сколько строк в каждой базе') }),
    example: { rows: 'example', limit: 20 }, output: state,
    run: async (q, ctx) => {
      if (q.rows === 'real' && !ctx.rights.full) throw forbidden(tr('Настоящие строки берёт в копию человек или агент с полным доступом. Возьмите rows: example'));
      const was = await ctx.call<CopyState>('GET', '/copy');
      if (was.status === 'ready' || was.status === 'making') throw conflict(tr('Копия уже есть. В ней может быть чужая работа: посмотрите sandbox.changes, а ненужную удалите через sandbox.remove'));
      return view(await ctx.call<CopyState>('POST', '/copy', q));
    },
  });
  registerOperation({
    id: 'sandbox.remove', title: mark('Удалить пробную копию'), about: mark('Удаляет копию вместе со всем, что в ней сделали и не внедрили. Рабочую систему не трогает.'), scope: 'sandbox', kind: 'remove', effect: 'forever', own: true, input: z.object({}), example: {}, output: done,
    run: async (_q, ctx) => ctx.call('DELETE', '/copy'),
  });
  registerOperation({
    id: 'sandbox.changes', title: mark('Чем копия отличается от рабочей системы'), about: mark('Что поменяли в пробной копии и что тем временем поменяли в рабочей системе. clash: это же место в рабочей системе уже другое. Перенести выбранное: sandbox.doc.'), scope: 'config', kind: 'read', words: mark('сравнить внедрить перенести из песочницы diff deploy'),
    input: z.object({}), example: {},
    output: z.object({
      changes: z.array(z.object({ path: z.string().describe('Адрес в документе настройки'), title: z.string().describe('Что это'), kind: z.enum(['add', 'change', 'remove']).describe('Новое, изменено, удалено'), lines: z.array(z.string()).describe('Что изменится'), clash: z.object({ lines: z.array(z.string()).describe('Что поменяли в рабочей системе'), by: z.string().nullable().describe('Кто'), at: time.nullable().describe('Когда'), partly: z.boolean().describe('Бесспорную часть можно взять отдельно: safe') }).nullable().describe('Спор с рабочей системой'), needs: z.array(z.string()).describe('Без чего работать не будет: адреса') })).describe('Изменения копии'),
      live: z.array(z.object({ path: z.string().describe('Адрес'), title: z.string().describe('Что это'), lines: z.array(z.string()).describe('Что поменяли'), by: z.string().nullable().describe('Кто'), at: time.nullable().describe('Когда') })).describe('Что поменяли в рабочей системе после создания копии'),
    }),
    run: async (_q, ctx) => {
      const r = await ctx.whole<CopyCompare>('GET', '/copy/changes');
      return { changes: r.changes.map(({ path, title, kind, lines, clash, needs }) => ({ path, title, kind, lines, clash, needs })), live: r.live.map(({ path, title, lines, by, at }) => ({ path, title, lines, by, at })) };
    },
  });
  registerOperation({
    id: 'sandbox.doc', title: mark('Взять изменения из копии документом'), about: mark('Документ настройки из выбранных изменений копии. Ничего не меняет: проверьте его через plan_config и примените через apply_config, там же действуют все проверки и откат. Процессы приходят черновиками.'), scope: 'config', kind: 'read', words: mark('внедрить перенести из песочницы в рабочую deploy'),
    input: z.object({ take: z.record(z.string().max(120), z.enum(['all', 'safe'])).describe('Адреса из sandbox.changes. all: взять всё, даже поверх чужой правки; safe: только то, чего в рабочей системе не меняли') }), example: { take: { 'processes.deal': 'safe' } },
    output: z.object({ doc: z.record(z.string(), z.unknown()).describe('Документ для plan_config и apply_config') }),
    run: async (q, ctx) => {
      // Тот же вопрос к правам, что и у маршрута сравнения.
      await ctx.whole('GET', '/copy');
      const copy = await loadCopy(ctx.app.sql);
      if (copy?.status !== 'ready') throw conflict(tr('Пробной копии нет или она ещё создаётся. Проверьте sandbox.state'));
      await needMove(ctx.app.sql, ctx.caller.user);
      return { doc: (await docFrom(ctx.app.sql, copy.db, q.take)) as unknown as Record<string, unknown> };
    },
  });
}

// ——— Проверить: из рабочей системы и из самой копии ———

registerOperation({
  id: 'sandbox.people', title: mark('Кто есть в пробной копии'), about: mark('Сотрудники копии с ролями и насколько её часы впереди. Имена в ней заменены на роль и номер.'), scope: 'sandbox', kind: 'read', input: z.object({}), example: {},
  output: z.object({ hoursAhead: z.number().describe('На сколько часов её время впереди настоящего'), waiting: z.number().describe('Сколько запросов ждут ответа'), people: z.array(z.object({ id: z.string().describe('id'), name: z.string().describe('Имя в копии'), roles: z.array(z.string()).describe('Роли'), team: z.string().nullable().describe('Команда') })).describe('Сотрудники') }),
  run: async (_q, ctx) => {
    const r = await ctx.call<CopyInside>('GET', `${at}/inside`);
    return { hoursAhead: Math.round(r.shift / 360_000) / 10, waiting: r.waiting, people: r.people.map(({ id, name, roles, team }) => ({ id, name, roles, team })) };
  },
});
registerOperation({
  id: 'sandbox.time', title: mark('Ускорить время в копии'), about: mark('Переводит часы пробной копии вперёд: срабатывают сроки, ожидания и расписания. Назад часы не идут.'), scope: 'sandbox', kind: 'write', own: true, words: mark('прошло дней перемотать подождать срок таймер'),
  input: z.object({ hours: z.number().min(1).max(24 * 366).describe('На сколько часов вперёд') }), example: { hours: 72 }, output: z.object({ hoursAhead: z.number().describe('Насколько часы копии теперь впереди') }),
  run: async (q, ctx) => ({ hoursAhead: Math.round((await ctx.call<{ shift: number }>('POST', `${at}/time`, q)).shift / 360_000) / 10 }),
});

const id = z.number().int().positive().describe('Номер из sandbox.sent');
registerOperation({
  id: 'sandbox.sent', title: mark('Что было бы отправлено'), about: mark('Письма, сообщения и запросы, которые пробная копия отправила бы наружу. Наружу из неё не уходит ничего.'), scope: 'sandbox', kind: 'read', words: mark('отправки письма запросы проверить песочница'),
  input: z.object({ waiting: z.boolean().default(false).describe('Только те, что ждут ответа'), before: z.number().int().positive().optional().describe('Раньше этого номера') }), example: { waiting: true },
  output: z.object({
    items: z.array(z.object({
      id, at: time.describe('Когда'), kind: z.string().describe('Чем: почта, запрос, SMS'), to: z.string().describe('Кому'), title: z.string().describe('Заголовок'), body: z.string().describe('Что ушло бы'), request: z.object({ id: z.string().describe('id'), no: z.number().describe('Номер'), title: z.string().describe('Название') }).nullable().describe('Заявка'),
      state: z.enum(['shown', 'example', 'waiting', 'answered']).describe('shown: ответ не нужен; example: подставлен пример; waiting: процесс ждёт ответа; answered: ответ вписан'), ask: z.array(z.object({ id: z.string().describe('Имя значения'), name: z.string().describe('Что это'), example: z.unknown().describe('Пример') })).describe('Каких значений ждут от сервиса'), replies: z.boolean().describe('Можно ответить за клиента'),
    })).describe('Отправки, новые сначала'),
    more: z.boolean().describe('Есть ещё раньше'),
  }),
  run: async (q, ctx: OperationContext) => {
    const query = new URLSearchParams({ ...(q.waiting ? { waiting: '1' } : {}), ...(q.before ? { before: String(q.before) } : {}) });
    const r = await ctx.call<{ items: ExitView[]; more: boolean }>('GET', `${at}/sent?${query}`);
    return { more: r.more, items: r.items.map((x) => ({ id: x.id, at: x.at, kind: tr(EXITS[x.kind].name), to: x.to, title: x.title, body: x.body, request: x.request, state: x.state, ask: x.ask, replies: x.replies })) };
  },
});
registerOperation({
  id: 'sandbox.answer', title: mark('Ответить за сервис'), about: mark('Вписывает ответ чужого сервиса на запрос пробной копии, и процесс идёт дальше. error: сервис отказал.'), scope: 'sandbox', kind: 'write', own: true,
  input: z.object({ id, values: z.record(z.string().max(300), z.unknown()).default({}).describe('Значения по именам из ask'), error: z.string().trim().min(1).max(500).optional().describe('Текст отказа сервиса'), keep: z.boolean().default(false).describe('Так же отвечать на следующие такие запросы') }),
  example: { id: 1, values: { status: 'ok' } }, output: done,
  run: async (q, ctx) => ctx.call('POST', `${at}/sent/${q.id}/answer`, { values: q.values, error: q.error ?? null, keep: q.keep }),
});
registerOperation({
  id: 'sandbox.reply', title: mark('Ответить за клиента'), about: mark('Как будто клиент сам ответил на сообщение, которое ему отправила бы пробная копия.'), scope: 'sandbox', kind: 'write', own: true,
  input: z.object({ id, text: z.string().trim().min(1).max(10_000).describe('Что написал клиент') }), example: { id: 1, text: 'Да, согласен' }, output: done,
  run: async (q, ctx) => ctx.call('POST', `${at}/sent/${q.id}/reply`, { text: q.text }),
});
