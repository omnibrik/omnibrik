// Почта для внешнего API и ИИ-агента. Прочитать письма и ответить на них можно операциями диалогов: почта там обычный канал.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import type { MailCheck, MailPage, MailSender, OptOut } from '@crm/shared/mail';
import { coverRoutes } from '../../core/coverage.ts';
import { bad } from '../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../core/operations.ts';
import { choose, type Named } from '../api/names.ts';
import { findPerson } from '../api/ops/people.ts';

const LETTERS = mark('Какие уведомления получать письмом, человек выбирает сам: письма приходят на его личный адрес.');
coverRoutes(
  [{ part: 'mailboxes' }, 'POST /mail/boxes', 'PATCH /mail/boxes/:id', 'DELETE /mail/boxes/:id'], [{ part: 'mail' }, 'PUT /mail/settings'], [{ op: 'trash.restore' }, 'POST /mail/boxes/:id/restore'],
  [{ op: 'mail.check' }, 'POST /mail/boxes/:id/check'], [{ op: 'people.invite' }, 'POST /mail/invite'], [{ op: 'mail.unsubscribe' }, 'POST /mail/optouts'], [{ op: 'mail.resubscribe' }, 'POST /mail/optouts/back'],
  [{ human: LETTERS }, 'PUT /mail/mine'], [{ none: 'Страница для человека снаружи: он открывает её по ссылке из письма' }, 'POST /mail/unsubscribe/:token', 'POST /mail/unsubscribe/:token/back'],
);

registerScope({ id: 'mail', name: mark('Почта'), about: mark('С каких ящиков система пишет, работают ли они и кто отписался от рассылок. Пароли ящиков через API не читаются'), levels: ['none', 'read', 'write'], caps: { read: ['settings'], write: ['settings'] } });

registerOperation({
  id: 'mail.boxes', title: mark('Почтовые ящики'), about: mark('Ящики, с которых можно писать. Их id нужны шагу «Отправить письмо».'), scope: 'mail', kind: 'read',
  input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id ящика'), name: z.string().describe('Название'), address: z.string().describe('Адрес'), reads: z.boolean().describe('Принимает письма') })).describe('Ящики') }),
  run: async (_q, ctx) => ({ items: await ctx.call<MailSender[]>('GET', '/mail/senders') }),
});
registerOperation({
  id: 'mail.optouts', title: mark('Кто отписался от рассылок'), about: mark('Адреса, на которые рассылка больше не уходит, новые сверху.'), scope: 'mail', kind: 'read',
  input: z.object({ search: z.string().max(200).default('').describe('Часть адреса'), offset: z.number().int().min(0).default(0).describe('Сколько пропустить. Для следующей страницы возьмите next из ответа') }), example: {},
  output: z.object({
    items: z.array(z.object({ address: z.string().describe('Адрес'), at: z.string().describe('Когда отписался'), how: z.string().describe('link: по ссылке, client: кнопкой в почте, letter: ответным письмом, hand: вписал сотрудник или программа'), boxes: z.array(z.string()).nullable().describe('Отписался только от этих ящиков. null: от всех') })).describe('Адреса'),
    next: z.number().nullable().describe('offset следующей страницы. null: это последняя'),
  }),
  run: async (q, ctx) => {
    const r = await ctx.call<{ items: OptOut[]; more: boolean }>('GET', `/mail/optouts?${new URLSearchParams({ search: q.search, offset: String(q.offset) })}`);
    // Адрес мог вписать посторонний.
    if (r.items.some((x) => x.how !== 'hand')) ctx.foreign();
    return { items: r.items, next: r.more ? q.offset + r.items.length : null };
  },
});
registerOperation({
  id: 'mail.unsubscribe', title: mark('Отписать адрес от рассылок'), about: mark('Рассылки на этот адрес больше не уйдут ни с одного ящика. Обычные письма по заявкам уходят как раньше.'), scope: 'mail', kind: 'write', words: mark('отписка больше не писать клиенту рассылка стоп unsubscribe opt out'),
  input: z.object({ address: z.string().max(320).describe('Адрес почты') }), example: { address: 'anna@example.com' }, output: z.object({ ok: z.boolean().describe('Готово') }), back: (_out, q) => tr('Вернуть: run mail.resubscribe с address: "{address}"', { address: q.address }),
  run: async (q, ctx) => {
    await ctx.call('POST', '/mail/optouts', { address: q.address });
    return { ok: true };
  },
});
registerOperation({
  id: 'mail.resubscribe', title: mark('Вернуть адрес в рассылки'), about: mark('Только если человек сам попросил снова присылать ему рассылки. Кто вернул, остаётся в журнале.'), scope: 'mail', kind: 'write', effect: 'clients',
  words: mark('снова подписать отписался по ошибке рассылка resubscribe opt in'), input: z.object({ address: z.string().max(320).describe('Адрес почты из mail.optouts') }), example: { address: 'anna@example.com' }, output: z.object({ ok: z.boolean().describe('Готово') }),
  back: (_out, q) => tr('Отписать снова: write mail.unsubscribe с address: "{address}"', { address: q.address }),
  run: async (q, ctx) => {
    await ctx.call('POST', '/mail/optouts/back', { address: q.address });
    return { ok: true };
  },
});

const boxInput = z.string().min(1).max(320).describe('Ящик: адрес, название или id');
async function findBox(ctx: OperationContext, wanted: string): Promise<Named & { address: string }> {
  const list = (await ctx.call<MailPage>('GET', '/mail/boxes')).boxes;
  return list.find((b) => b.address === wanted.trim().toLowerCase()) ?? choose(list, wanted, tr('Ящика «{name}» нет', { name: wanted }));
}
const part = z.object({ ok: z.boolean().describe('Работает'), text: z.string().describe('Что случилось') });
registerOperation({
  id: 'mail.check', title: mark('Проверить почтовый ящик'), about: mark('Ящик отправляет письмо самому себе и ждёт его во входящих. Занимает до минуты. Сам ящик меняет настройка, раздел mailboxes.'), scope: 'mail', kind: 'write', own: true,
  words: mark('почта не работает не приходят не уходят письма ящик тест проверка связи test mailbox'), input: z.object({ box: boxInput }), example: { box: 'info@example.com' },
  output: z.object({ id: z.string().describe('id ящика'), sent: part.describe('Отправка'), received: part.nullable().describe('Приём. null: ящик только отправляет') }), trace: (out) => ({ mailbox: out.id, ok: out.sent.ok && out.received?.ok !== false }),
  run: async (q, ctx) => {
    const { id } = await findBox(ctx, q.box);
    return { id, ...(await ctx.call<MailCheck>('POST', `/mail/boxes/${id}/check`)) };
  },
});
registerOperation({
  id: 'mail.password', title: mark('Записать пароль почтового ящика'), about: mark('Без пароля новый ящик не работает. Обратно пароль не прочитать. Лучше, если его впишет сам человек: Настройки, «Почта». Потом проверьте ящик: mail.check.'), scope: 'mail', kind: 'write', extra: 'secrets', effect: 'send',
  words: mark('пароль приложения почты вход в ящик mailbox password'), input: z.object({ box: boxInput, value: z.string().min(1).max(500).describe('Пароль. У Gmail, Яндекса и Mail.ru это пароль приложения') }), example: { box: 'info@example.com', value: 'example' },
  output: z.object({ id: z.string().describe('id ящика') }), trace: (out) => ({ mailbox: out.id }),
  run: async (q, ctx) => {
    const { id } = await findBox(ctx, q.box);
    await ctx.call('PATCH', `/mail/boxes/${id}`, { password: q.value });
    return { id };
  },
});
registerOperation({
  id: 'people.invite', title: mark('Пригласить сотрудника письмом'), about: mark('Письмо с адресом CRM и логином тому, кто ещё ни разу не вошёл. Временного пароля в письме нет: его передаёт человек. Нужен ящик системы: настройка, раздел mail.'), scope: 'people', kind: 'write', own: true, effect: 'outside',
  words: mark('приглашение новому сотруднику отправить на почту логин ссылку на вход invite email'), input: z.object({ person: z.string().min(1).max(200).describe('Сотрудник: имя, логин или id'), address: z.string().max(320).describe('Куда отправить') }), example: { person: 'Анна', address: 'anna@example.com' },
  output: z.object({ id: z.string().describe('id сотрудника') }), trace: (out) => ({ user: out.id }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    if (!p.login) throw bad(tr('У этого сотрудника нет логина'));
    await ctx.call('POST', '/mail/invite', { login: p.login, address: q.address });
    return { id: p.id };
  },
});
