// Обновления, копии и пожелания для ИИ-агента и API. Агент всё проверяет сам, а ставит и восстанавливает по кнопке человека, если владелец не решил иначе.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { NEWS_PARTS, VERSION, WISH_STATES, type SystemView, type Wish } from '@crm/shared/upgrade/system';
import { missing } from '../../core/errors.ts';
import { registerOperation, type OperationContext } from '../../core/operations.ts';
import { time } from '../api/names.ts';
import { wishBody } from './wishes.ts';

const keys = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as [T, ...T[]];
const load = (ctx: OperationContext) => ctx.whole<SystemView>('GET', '/system');
const count = z.number();
const jobOut = z.object({
  kind: z.string().describe('backup, rehearse, update или restore'), from: z.string().describe('С какой версии'), to: z.string().describe('На какую'), started: time.describe('Начало'), finished: time.nullable().describe('Конец. null: ещё идёт'), stage: z.string().describe('На каком шаге'),
  result: z.string().nullable().describe('ok: сделано; failed: не сделано, рабочую систему не трогали; undone: не вышло, система возвращена как была; broken: нужен человек на сервере; null: ещё идёт'), error: z.string().nullable().describe('Причина'),
  checks: z.array(z.object({ ok: z.boolean(), text: z.string() })).nullable().describe('Что проверено после перехода'),
});
const job = (j: SystemView['job']): z.input<typeof jobOut> | null => j && { kind: j.kind, from: j.from, to: j.to, started: j.startedAt, finished: j.finishedAt, stage: j.stage, result: j.result, error: j.error, checks: j.report };
const asked = z.object({ id: z.string().describe('id просьбы: по нему её отменяют'), at: time.describe('Когда начнётся') });
const version = z.string().regex(VERSION, 'Номер версии вида 1.2.0');
/** Служба работает минутами, поэтому ответ приходит раньше результата. */
const later = () => tr('Служба на сервере работает несколько минут. Ход и результат покажет system.state');

registerOperation({
  id: 'system.state', title: mark('Версия и обновления CRM'), about: mark('Какая версия стоит, есть ли новая, что служба обновлений делает сейчас и чем закончила, есть ли к чему вернуться. managed: false значит, что службы на сервере нет и обновляют руками.'), scope: 'system', kind: 'read',
  words: mark('версия crm обновление обновить система какая стоит новая вышла ход прогресс update version upgrade'), input: z.object({}), example: {},
  output: z.object({
    version: z.string().describe('Стоит версия'), managed: z.boolean().describe('Есть ли служба обновлений'), asleep: z.boolean().describe('Служба давно не просыпалась'), new_version: z.string().nullable().describe('На какую можно перейти'),
    new_care: z.boolean().describe('Новая версия требует внимания: прочитайте system.news'), working: jobOut.nullable().describe('Последняя работа службы'), waiting: z.array(z.object({ id: z.string(), kind: z.string(), version: z.string().nullable(), at: time, state: z.string() })).describe('Просьбы, которые ещё не выполнены'),
    previous: z.object({ version: z.string(), at: time }).nullable().describe('Прежняя версия: к ней возвращает system.back'), source: z.string().describe('Откуда узнаём о новых версиях: github это выпуски проекта, иначе адрес. Пусто: ниоткуда'), checked: time.nullable().describe('Когда спрашивали о новых версиях'),
  }),
  run: async (_q, ctx) => {
    const s = await load(ctx);
    return {
      version: s.version, managed: s.managed, asleep: s.asleep, new_version: s.release?.version ?? null, new_care: s.release?.care ?? false, working: job(s.job), waiting: s.asks.filter((a) => a.state !== 'done').map(({ id, kind, version: v, at, state }) => ({ id, kind, version: v, at, state })),
      previous: s.previous && { version: s.previous.version, at: s.previous.at }, source: s.source, checked: s.checkedAt,
    };
  },
});
registerOperation({
  id: 'system.news', title: mark('Что нового в новой версии CRM'), about: mark('Все версии после стоящей: что появилось, что изменилось в поведении и что нужно сделать руками. Перескажите человеку главное до обновления, а раздел «Нужно сделать» целиком.'), scope: 'system', kind: 'read',
  words: mark('что нового изменения список версия релиз changelog release notes'), input: z.object({}), example: {},
  output: z.object({ version: z.string().nullable().describe('Новая версия. null: новой нет'), care: z.boolean().describe('Требует внимания администратора'), versions: z.array(z.object({ version: z.string(), date: z.string(), about: z.string(), parts: z.array(z.object({ title: z.string(), items: z.array(z.string()) })) })) }),
  run: async (_q, ctx) => {
    const { release: r } = await load(ctx);
    return { version: r?.version ?? null, care: r?.care ?? false, versions: (r?.news ?? []).map((n) => ({ ...n, parts: n.parts.map((p) => ({ title: NEWS_PARTS[p.kind], items: p.items })) })) };
  },
});
registerOperation({
  id: 'system.look', title: mark('Узнать о новых версиях CRM'), about: mark('Спрашивает прямо сейчас там, где выбрано: обычно это выпуски проекта на GitHub. Данные компании не отправляются. Место меняют через apply_config: updates.source.'), scope: 'system', kind: 'write', own: true,
  words: mark('проверить обновления есть ли новая версия check for updates'), input: z.object({}), example: {}, output: z.object({ version: z.string().nullable().describe('Новая версия. null: стоит последняя') }),
  run: async (_q, ctx) => ({ version: (await ctx.whole<{ release: { version: string } | null }>('POST', '/system/look', {})).release?.version ?? null }),
});
registerOperation({
  id: 'system.rehearsal', title: mark('Последняя репетиция обновления'), about: mark('Чем закончилась последняя репетиция: служба восстанавливает копию отдельно, обновляет её и сверяет строки, заявки, остатки и права.'), scope: 'system', kind: 'read',
  words: mark('репетиция проверка обновления результат прошла rehearsal'), input: z.object({}), example: {}, output: z.object({ last: jobOut.nullable().describe('null: репетиций ещё не было') }),
  run: async (_q, ctx) => {
    const s = await load(ctx);
    return { last: job([s.job, ...s.past].find((j) => j && (j.kind === 'rehearse' || j.kind === 'update')) ?? null) };
  },
});
registerOperation({
  id: 'system.rehearse', title: mark('Отрепетировать обновление CRM'), about: mark('Обновляет не саму систему, а её копию, и проверяет результат. Рабочая система не останавливается и не меняется. Делайте это перед system.update: оно само репетирует ещё раз, но о проблеме лучше узнать днём.'), scope: 'system', kind: 'write',
  words: mark('проверить обновление заранее попробовать на копии test upgrade'), input: z.object({ version: version.optional().describe('Версия. Без неё самая новая') }), example: {}, output: asked, trace: (out) => ({ ask: out.id }), back: later,
  run: async (q, ctx) => ctx.whole('POST', '/system/asks', { kind: 'rehearse', ...q }),
});
registerOperation({
  id: 'system.update', title: mark('Обновить CRM'), about: mark('Ставит новую версию: полная копия, репетиция на ней, закрытый на несколько минут вход, переход, проверка. Ошибка на любом шаге сама возвращает прежнюю версию. Сначала прочитайте system.news и расскажите человеку, что изменится. night: true начнёт в часы, выбранные для обновлений.'), scope: 'system', kind: 'write', effect: 'upkeep',
  words: mark('обновить поставить новую версию обновись crm upgrade install'), input: z.object({ version: version.optional().describe('Версия. Без неё самая новая'), night: z.boolean().default(false).describe('true: ночью, а не сейчас') }), example: { night: true }, output: asked,
  trace: (out) => ({ ask: out.id }), back: () => `${later()}. ${tr('Отменить до начала: system.cancel. Вернуть прежнюю версию потом: system.back')}`,
  run: async (q, ctx) => ctx.whole('POST', '/system/asks', { kind: 'update', ...q }),
});
registerOperation({
  id: 'system.back', title: mark('Вернуть прежнюю версию CRM'), about: mark('Возвращает версию и данные на миг последнего обновления. Всё, что люди сделали после него, из системы исчезнет и останется только в копии. Скажите человеку, сколько это заявок и строк: system.state и system.backups.'), scope: 'system', kind: 'write', effect: 'upkeep',
  words: mark('откатить обновление назад прошлая версия rollback downgrade'), input: z.object({}), example: {}, output: asked, trace: (out) => ({ ask: out.id }), back: later,
  run: async (_q, ctx) => ctx.whole('POST', '/system/asks', { kind: 'back' }),
});
registerOperation({
  id: 'system.cancel', title: mark('Отменить просьбу к службе обновлений'), about: mark('Пока служба не начала: например, обновление, назначенное на ночь.'), scope: 'system', kind: 'write', words: mark('отменить обновление не обновлять ночью передумал cancel update'),
  input: z.object({ id: z.guid().describe('id просьбы из system.state') }), example: { id: '0199f1c0-0000-7000-8000-000000000000' }, output: z.object({ id: z.string().describe('id') }), trace: (out) => ({ ask: out.id }),
  run: async (q, ctx) => {
    await ctx.whole('DELETE', `/system/asks/${q.id}`);
    return q;
  },
});
registerOperation({
  id: 'system.backups', title: mark('Резервные копии'), about: mark('Полные копии системы на сервере: база, файлы и ключ. tried: копию восстанавливали отдельно, и она сошлась. Удаляет копии только человек.'), scope: 'system', kind: 'read',
  words: mark('резервная копия бэкап список сохранение данных backup list'), input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id: его передают в system.restore'), at: time.describe('Когда сделана'), version: z.string().describe('Версия CRM'), kind: z.string().describe('daily по расписанию, hand вручную, update перед обновлением, restore перед восстановлением'), bytes: count.describe('Размер, байт'), tried: z.boolean().nullable().describe('Проверена ли восстановлением. null: не проверялась'), away: z.boolean().nullable().describe('Ушла ли на другой диск или сервер. null: место не задано') })) }),
  run: async (_q, ctx) => ({ items: (await load(ctx)).backups.map((b) => ({ id: b.id, at: b.at, version: b.version, kind: b.kind, bytes: b.bytes, tried: b.tried?.ok ?? null, away: b.away?.ok ?? null })) }),
});
registerOperation({
  id: 'system.backup', title: mark('Сделать резервную копию сейчас'), about: mark('База, файлы и ключ шифрования целиком. Система при этом работает. Полезно перед большими изменениями.'), scope: 'system', kind: 'write',
  words: mark('сделать копию бэкап сохранить данные сейчас make backup'), input: z.object({}), example: {}, output: asked, trace: (out) => ({ ask: out.id }), back: later,
  run: async (_q, ctx) => ctx.whole('POST', '/system/asks', { kind: 'backup' }),
});
registerOperation({
  id: 'system.restore', title: mark('Восстановить CRM из копии'), about: mark('Возвращает всю систему на день копии. Сделанное после неё исчезнет из системы и останется в отдельной копии, входить всем придётся заново. Одну базу, строку или настройку возвращают иначе: trash.restore и undo_config.'), scope: 'system', kind: 'write', effect: 'upkeep',
  words: mark('восстановить из копии вернуть данные бэкап restore backup'), input: z.object({ backup: z.string().max(60).describe('id копии из system.backups') }), example: { backup: '20270101-030000-daily' }, output: asked, trace: (out, q) => ({ ask: out.id, backup: q.backup }), back: later,
  run: async (q, ctx) => ctx.whole('POST', '/system/asks', { kind: 'restore', ...q }),
});

// ——— Пожелания ———

const wishOut = z.object({ id: z.string().describe('id'), kind: z.string().describe('idea предложение, bug ошибка'), text: z.string().describe('Что написал человек'), page: z.string().describe('На какой странице'), version: z.string().describe('Версия CRM'), state: z.string().describe('new, doing, done или declined'), note: z.string().describe('Ответ администратора'), at: time.describe('Когда'), by: z.string().nullable().describe('Кто') });
registerOperation({
  id: 'wishes.list', title: mark('Пожелания и ошибки от сотрудников'), about: mark('Что сотрудники предложили улучшить и на что пожаловались кнопкой в меню профиля.'), scope: 'system', kind: 'read', words: mark('предложения пожелания жалобы ошибки сотрудников обратная связь feedback bug report'),
  input: z.object({ state: z.enum(keys(WISH_STATES)).optional().describe('Только в этом состоянии') }), example: { state: 'new' }, output: z.object({ items: z.array(wishOut) }),
  run: async (q, ctx) => {
    const { items } = await ctx.whole<{ items: Wish[] }>('GET', `/wishes${q.state ? `?state=${q.state}` : ''}`);
    // Пожелание пишет любой сотрудник, а читает его агент человека с правом на настройку.
    if (items.some((w) => w.user?.id !== ctx.user.id)) ctx.foreign();
    return { items: items.map((w) => ({ id: w.id, kind: w.kind, text: w.text, page: w.page, version: w.version, state: w.state, note: w.note, at: w.createdAt, by: w.user?.name ?? null })) };
  },
});
registerOperation({
  id: 'wishes.create', title: mark('Предложить улучшение или сообщить об ошибке'), about: mark('Записывает предложение от имени владельца подключения в список, который разбирает администратор. Разработчику само ничего не уходит.'), scope: 'system', kind: 'write', words: mark('предложить улучшение сообщить об ошибке suggest report a bug'),
  input: wishBody.omit({ fileId: true }), example: { kind: 'idea', text: 'Показывать остаток склада прямо в заявке', page: '/tasks' }, output: z.object({ id: z.string().describe('id') }), trace: (out) => ({ wish: out.id }),
  run: async (q, ctx) => ctx.whole('POST', '/wishes', q),
});
registerOperation({
  id: 'wishes.change', title: mark('Ответить на пожелание'), about: mark('Меняет состояние и ответ. Автор получит уведомление.'), scope: 'system', kind: 'write', words: mark('ответить на предложение закрыть ошибку состояние пожелания'),
  input: z.object({ id: z.guid().describe('id из wishes.list'), state: z.enum(keys(WISH_STATES)).optional().describe('Новое состояние'), note: z.string().max(2000).optional().describe('Ответ автору') }), example: { id: '0199f1c0-0000-7000-8000-000000000000', state: 'done', note: 'Готово' }, output: z.object({ id: z.string().describe('id') }), trace: (out) => ({ wish: out.id }),
  run: async ({ id, ...q }, ctx) => {
    if (!q.state && q.note === undefined) throw missing('Укажите state или note');
    await ctx.whole('PATCH', `/wishes/${id}`, q);
    return { id };
  },
});
