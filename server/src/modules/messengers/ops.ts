// Номера через мост для внешнего API и ИИ-агента: посмотреть. Заводит и меняет их настройка, раздел channels. Вход и «Личное» остаются человеку.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { NUMBER_STATES, type MessengersPage } from '@crm/shared/messengers';
import type { ChannelsPage } from '@crm/shared/talk';
import { registerOperation } from '../../core/operations.ts';
import { time } from '../api/names.ts';

registerOperation({
  id: 'messengers.numbers', title: mark('Номера, подключённые через мост'), about: mark('Обычные номера и аккаунты мессенджеров, подключённые через мост: работают ли, почему нет и что делать, что стоит в их правилах. Завести номер, назвать, открыть ролям и поменять правила можно настройкой, раздел channels. Входит всегда человек: снимает код с экрана телефоном или вписывает имя и пароль в «Настройках», «Каналы».'), scope: 'messengers', kind: 'read',
  words: mark('обычный номер аккаунт whatsapp телеграм instagram инстаграм вышел заблокирован войти заново qr код телефон number status'), input: z.object({}), example: {},
  output: z.object({
    items: z.array(z.object({
      id: z.string().describe('id подключения'), name: z.string().describe('Название'), channel: z.string().describe('id канала'), phone: z.string().describe('Номер компании. Пусто: ещё не подключали или сервис его не называет'), nick: z.string().optional().describe('@имя аккаунта, если оно есть'),
      state: z.enum(['new', 'on', 'wait', 'out', 'limited', 'failed', 'down', 'shut']).describe('on: работает, new: ещё не вошли, wait: связь восстанавливается сама, out: нужно войти заново, limited: мессенджер ограничил номер, failed: не работает, down: стоит программа моста, смотрите bridges.state, shut: такие подключения запретил тот, кто настраивал сервер'),
      text: z.string().describe('То же словами'), since: time.nullable().describe('С какого времени'), why: z.string().nullable().describe('Почему не работает и что делать'),
      vanish: z.enum(['wipe', 'keep']).describe('Исчезающие сообщения. wipe: стирать и в CRM, keep: хранить'), calls: z.enum(['wait', 'note', 'off']).describe('Звонки. wait: записать и ждать ответа, note: только записать, off: не показывать'),
      personal: z.number().describe('Сколько личных чатов не берём'), agreed: time.nullable().describe('Когда человек согласился с риском. null: спросим при входе'),
    })).describe('Номера'),
  }),
  run: async (_q, ctx) => {
    const { accounts } = await ctx.whole<ChannelsPage>('GET', '/channels');
    const { numbers } = await ctx.whole<MessengersPage>('GET', '/messengers');
    return { items: numbers.map((n) => ({ id: n.id, name: accounts.find((a) => a.id === n.id)?.name ?? '', channel: n.channel, phone: n.phone, ...(n.nick ? { nick: n.nick } : {}), state: n.state, text: tr(NUMBER_STATES[n.state]), since: n.since, why: n.why, ...n.rules, personal: n.personal, agreed: n.agreed?.at ?? null })) };
  },
});
