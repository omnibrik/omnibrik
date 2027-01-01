// Подключения каналов для внешнего API и ИИ-агента. Заводит и меняет их раздел настройки channels, а ключи лучше вписать человеку.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import type { AccountView, ChannelsPage } from '@crm/shared/talk';
import { coverRoutes } from '../../core/coverage.ts';
import { bad } from '../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { choose } from '../api/names.ts';

coverRoutes(
  [{ part: 'channels' }, 'POST /channels/accounts', 'PATCH /channels/accounts/:id', 'DELETE /channels/accounts/:id'], [{ op: 'trash.restore' }, 'POST /channels/accounts/:id/restore'],
  [{ op: 'messengers.check' }, 'POST /channels/accounts/:id/check'], [{ op: 'messengers.answer' }, 'POST /channels/asks/:channel/:id/accept', 'POST /channels/asks/:channel/:id/refuse'], [{ op: 'messengers.pause' }, 'POST /channels/accounts/:id/pause', 'POST /channels/accounts/:id/resume'],
  [{ op: 'messages.change' }, 'PATCH /inbox/messages/:id', 'DELETE /inbox/messages/:id', 'PUT /inbox/messages/:id/reaction'], [{ op: 'dialogs.change' }, 'POST /inbox/:id/read'],
  [{ none: 'Отметка «печатает»: клиент видит её, только пока человек набирает текст. Программа отправляет готовое сообщение' }, 'POST /inbox/:id/typing'],
);

registerScope({ id: 'messengers', name: mark('Каналы переписки'), about: mark('Подключённые номера и аккаунты: работают ли они и не стоит ли отправка. Ключи подключений через API не читаются'), levels: ['none', 'read', 'write'], caps: { read: ['settings'], write: ['settings'] } });

const accountInput = z.string().min(1).max(200).describe('Подключение: название или id из messengers.list');
type Real = AccountView & { id: string };
async function findOne(ctx: OperationContext, wanted: string): Promise<Real> {
  const list = (await ctx.call<ChannelsPage>('GET', '/channels')).accounts.filter((a): a is Real => a.id !== null);
  return choose(list, wanted, tr('Подключения «{name}» нет', { name: wanted }));
}
const fieldOut = z.object({ id: z.string().describe('id поля для data в настройке'), name: z.string().describe('Что вписать'), hint: z.string().optional().describe('Где это взять'), required: z.boolean().describe('Обязательно'), secret: z.boolean().describe('Ключ или пароль: в настройку не пишется'), options: z.array(z.object({ value: z.string().describe('Что писать в data'), label: z.string().describe('Что это значит') })).optional().describe('Из чего выбирать') });
registerOperation({
  id: 'messengers.list', title: mark('Подключения каналов'), about: mark('Какие мессенджеры можно подключить и какими способами, что для этого сделать и вписать, какие номера и аккаунты уже подключены и почему не работают, кто просится подключиться. Подключает и меняет их настройка, раздел channels.'), scope: 'messengers', kind: 'read',
  words: mark('подключить номер мессенджер канал ватсап не работает не приходят сообщения whatsapp telegram instagram connect'), input: z.object({}), example: {},
  output: z.object({
    messengers: z.array(z.object({
      name: z.string().describe('Мессенджер'),
      ways: z.array(z.object({
        channel: z.string().nullable().describe('id канала. null: такого способа ещё нет'), name: z.string().describe('Способ'), official: z.boolean().describe('Разрешён самим сервисом'), state: z.enum(['ready', 'soon', 'off']).describe('ready: можно подключить, soon: ещё не готов, off: выключен на этом сервере'),
        about: z.array(z.string()).describe('Чем отличается: цена, срок ответа, риск'), status: z.string().nullable().describe('Работает ли, если подключают на отдельной странице'), obstacle: z.string().nullable().describe('Чего не хватает самому серверу: пока это не исправят, подключение не заработает. null: всего хватает'),
        hidden: z.boolean().describe('true: компания решила этот способ не показывать, и подключить им ничего нельзя. Показать его решает администратор: правило officialWays в разделе choices'),
      })).describe('Способы'),
    })).describe('Мессенджеры и способы их подключить'),
    asks: z.array(z.object({ id: z.string().describe('id просьбы'), channel: z.string().describe('id канала'), name: z.string().describe('Кто просится'), text: z.string().describe('Что проверить') })).describe('Аккаунты, которые подключили у самого сервиса и которые ждут подтверждения: messengers.answer'),
    channels: z.array(z.object({ id: z.string().describe('id канала'), name: z.string().describe('Название'), note: z.string().nullable().describe('Пометка, например «неофициально»'), oneByOne: z.boolean().describe('Только личные сообщения: рассылок нет'), connects: z.boolean().describe('Номера подключают в настройке channels'), fields: z.array(fieldOut).describe('Что вписать'), steps: z.array(z.object({ title: z.string().describe('Шаг'), text: z.array(z.string()).describe('Что сделать'), url: z.string().optional().describe('Где'), copy: z.array(z.object({ name: z.string().describe('Куда вставить'), value: z.string().describe('Что вставить') })).optional().describe('Что вписать у сервиса') })).describe('Пошаговая инструкция') })).describe('Каналы'),
    accounts: z.array(z.object({
      id: z.string().nullable().describe('id подключения. null: номер ведёт модуль, правил для него ещё нет'), channel: z.string().describe('id канала'), name: z.string().describe('Название'), status: z.enum(['new', 'ok', 'error']).describe('new: ещё не проверено, ok: работает, error: не работает'),
      error: z.string().nullable().describe('Почему не работает'), paused: z.string().nullable().describe('Почему отправка остановлена. null: работает'), waiting: z.number().describe('Сколько сообщений ждут отправки'), secrets: z.array(z.string()).describe('Какие ключи вписаны. Самих ключей нет'),
      first: z.boolean().describe('Сотрудники могут писать первыми'), robots: z.boolean().describe('Могут отвечать процессы и программы'), facts: z.array(z.object({ name: z.string().describe('Что'), text: z.string().describe('Сведения') })).describe('Номер, срок ключа, шаблоны'),
    })).describe('Подключения'),
    gone: z.array(z.object({ id: z.string().describe('id подключения'), channel: z.string().describe('id канала'), name: z.string().describe('Название'), at: z.string().describe('Когда отключили') })).describe('Отключённые: переписка осталась, вернуть можно операцией trash.restore, ключи потом вписывают заново'),
  }),
  run: async (_q, ctx) => {
    const p = await ctx.call<ChannelsPage>('GET', '/channels');
    return {
      messengers: p.messengers.map((m) => ({ name: m.name, ways: m.ways.map((w) => ({ channel: w.channel, name: w.name, official: w.official, state: w.state, about: w.lines, status: w.status?.text ?? null, obstacle: w.obstacle, hidden: !!w.hidden })) })), asks: p.asks,
      channels: p.channels.map((c) => ({ id: c.id, name: c.name, note: c.note ?? null, oneByOne: c.oneByOne, connects: c.connects, fields: c.fields.map((f) => ({ id: f.id, name: f.name, ...(f.hint ? { hint: f.hint } : {}), required: !!f.required, secret: !!f.secret, ...(f.options ? { options: f.options } : {}) })), steps: c.guide.map((s) => ({ title: s.title, text: s.text, ...(s.link ? { url: s.link.url } : {}), ...(s.copy ? { copy: s.copy } : {}) })) })),
      accounts: p.accounts.map(({ id, channel, name, status, error, paused, waiting, secrets, first, robots, facts }) => ({ id, channel, name, status, error, paused, waiting, secrets, first, robots, facts: facts.map((f) => ({ name: f.name, text: f.text })) })),
      gone: p.gone,
    };
  },
});
registerOperation({
  id: 'messengers.check', title: mark('Проверить подключение канала'), about: mark('Спрашивает у сервиса, работает ли подключение. Клиентам ничего не уходит.'), scope: 'messengers', kind: 'write', own: true,
  words: mark('проверить связь канал не работает мессенджер test connection'), input: z.object({ account: accountInput }), example: { account: 'Отдел продаж' }, output: z.object({ id: z.string().describe('id подключения'), ok: z.boolean().describe('Работает'), text: z.string().describe('Что случилось') }), trace: (out) => ({ channel: out.id, ok: out.ok }),
  run: async (q, ctx) => {
    const { id } = await findOne(ctx, q.account);
    return { id, ...(await ctx.call<{ ok: boolean; text: string }>('POST', `/channels/accounts/${id}/check`)) };
  },
});
registerOperation({
  id: 'messengers.answer', title: mark('Ответить на просьбу о подключении'), about: mark('Кто-то подключил к вашему боту свой аккаунт Телеграма. Подтверждать можно, только если человек сказал, что это аккаунт компании: после этого его личные чаты попадут во «Входящие».'), scope: 'messengers', kind: 'write', effect: 'clients',
  words: mark('подтвердить аккаунт телеграм бизнес свой чужой просится accept account'), input: z.object({ ask: z.string().min(1).max(200).describe('id из messengers.list, поле asks'), ours: z.boolean().describe('true: аккаунт компании, false: чужой') }), example: { ask: '0197a000-0000-7000-8000-000000000000', ours: false },
  output: z.object({ id: z.string().nullable().describe('id подключения. null: отказали') }), trace: (out, q) => ({ ask: q.ask, channel: out.id }),
  run: async (q, ctx) => {
    const ask = (await ctx.call<ChannelsPage>('GET', '/channels')).asks.find((x) => x.id === q.ask);
    if (!ask) throw bad(tr('Такой просьбы нет: её уже решили или отозвали'));
    const { id } = await ctx.call<{ id?: string }>('POST', `/channels/asks/${ask.channel}/${ask.id}/${q.ours ? 'accept' : 'refuse'}`);
    return { id: id ?? null };
  },
});
registerOperation({
  id: 'messengers.pause', title: mark('Остановить или включить отправку через подключение'), about: mark('Остановленное подключение принимает сообщения, а ответы ждут в очереди. Если отправка остановилась сама, сначала разберитесь, что её вызвало: причина в messengers.list, поле paused.'), scope: 'messengers', kind: 'write', effect: 'clients',
  words: mark('пауза остановить отправку возобновить включить снова pause resume'), input: z.object({ account: accountInput, on: z.boolean().describe('false: остановить отправку, true: включить, и то, что ждало, уйдёт сразу') }), example: { account: 'Отдел продаж', on: false }, output: z.object({ id: z.string().describe('id подключения') }), trace: (out, q) => ({ channel: out.id, on: q.on }),
  back: (_out, q) => tr('Вернуть: run messengers.pause с account: "{account}" и on: {on}', { account: q.account, on: String(!q.on) }),
  run: async (q, ctx) => {
    const { id } = await findOne(ctx, q.account);
    await ctx.call('POST', `/channels/accounts/${id}/${q.on ? 'resume' : 'pause'}`);
    return { id };
  },
});
registerOperation({
  id: 'messengers.secret', title: mark('Записать ключ подключения'), about: mark('Обратно ключ не прочитать. Лучше, если его впишет сам человек: Настройки, «Каналы». Потом проверьте подключение: messengers.check.'), scope: 'messengers', kind: 'write', extra: 'secrets', effect: 'send',
  words: mark('ключ токен доступ подключение канал token key'), input: z.object({ account: accountInput, field: z.string().min(1).max(60).describe('id поля с secret: true из messengers.list'), value: z.string().min(1).max(10_000).describe('Ключ') }), example: { account: 'Отдел продаж', field: 'token', value: 'example' },
  output: z.object({ id: z.string().describe('id подключения') }), trace: (out, q) => ({ channel: out.id, field: q.field }),
  run: async (q, ctx) => {
    const a = await findOne(ctx, q.account);
    const { channels } = await ctx.call<ChannelsPage>('GET', '/channels');
    if (!channels.find((c) => c.id === a.channel)?.fields.some((f) => f.id === q.field && f.secret)) throw bad(tr('Ключа «{name}» у этого канала нет', { name: q.field }));
    await ctx.call('PATCH', `/channels/accounts/${a.id}`, { secrets: { [q.field]: q.value } });
    return { id: a.id };
  },
});
