// Мосты для внешнего API и ИИ-агента: посмотреть, поставить, обновить. Вход номера остаётся человеку: код с экрана снимает его телефон.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { type BridgeDo, type BridgesPage, isBridgeNet } from '@crm/shared/upgrade/bridges';
import { VERSION } from '@crm/shared/upgrade/system';
import { registerOperation, type OperationContext } from '../../core/operations.ts';
import { time } from '../api/names.ts';

const net = z.string().refine(isBridgeNet, 'Такого моста нет. Посмотрите bridges.state').describe('Какой мессенджер, как в bridges.state: wa это WhatsApp, tg это Телеграм, ig это Instagram');
const version = z.string().regex(VERSION, 'Номер версии вида 1.2.0').optional().describe('Версия. Без неё самая новая из проверенных');
const asked = z.object({ id: z.string().describe('id просьбы'), version: z.string().nullable().describe('Какая версия ставится') });
/** Служба работает минутами, поэтому ответ приходит раньше результата. */
const later = () => tr('Служба на сервере работает несколько минут. Ход и результат покажет bridges.state');
const ask = (ctx: OperationContext, where: string, what: BridgeDo, v?: string) => ctx.whole<{ id: string; version: string | null }>('POST', `/bridges/${where}/ask`, { do: what, ...(v ? { version: v } : {}) });

const view = (p: BridgesPage) => ({
  obstacle: p.off?.text ?? null, checked: p.list.checkedAt, check_error: p.list.error,
  bridges: p.bridges.map((b) => ({
    net: b.net, channel: b.channel, program: b.program.name, license: `${b.program.license}, ${b.program.licenseUrl}`, source: b.program.source ?? b.program.home, state: b.state, version: b.version, previous: b.previous, new_version: b.next?.version ?? null, urgent: b.next?.urgent ?? false,
    why: b.next?.why ?? null, stopped: b.stopped, working: b.job && { do: b.job.do, stage: b.job.stage, text: b.job.text, started: b.job.startedAt }, error: b.error, numbers: b.numbers, needs_keys: b.app === null,
  })),
});
const page = z.object({
  obstacle: z.string().nullable().describe('Почему на этом сервере мост не поставить и что сделать. null: можно'), checked: time.nullable().describe('Когда спрашивали о новых версиях'), check_error: z.string().nullable().describe('Почему узнать не вышло'),
  bridges: z.array(z.object({
    net: z.string().describe('id моста: wa это WhatsApp, tg это Телеграм, ig это Instagram'), channel: z.string().describe('id канала переписки'), program: z.string().describe('Название чужой программы'), license: z.string().describe('Её лицензия'), source: z.string().describe('Её исходный код'),
    state: z.enum(['none', 'busy', 'on', 'off', 'down']).describe('none: не поставлен, busy: служба им занята, on: работает, off: выключен человеком, down: должен работать, а не работает'),
    version: z.string().nullable().describe('Стоит версия'), previous: z.string().nullable().describe('К чему можно вернуться: bridges.back'), new_version: z.string().nullable().describe('Какую проверенную версию можно поставить'), urgent: z.boolean().describe('Её ставят срочно'), why: z.string().nullable().describe('Почему срочно'), stopped: z.string().nullable().describe('Стоящую версию отозвали: почему'),
    working: z.object({ do: z.string().describe('Что делает служба'), stage: z.string().describe('На каком шаге'), text: z.string().describe('То же словами'), started: time.describe('Начало') }).nullable().describe('null: служба свободна'), error: z.string().nullable().describe('Последняя неудача'), numbers: z.number().describe('Сколько номеров через него работает'),
    needs_keys: z.boolean().describe('true: сначала человек должен вписать ключи приложения на странице «Каналы», без них программу не поставить'),
  })).describe('Мосты'),
});

registerOperation({
  id: 'bridges.state', title: mark('Программы мостов'), about: mark('Мост это чужая программа на вашем сервере: через неё CRM пишет с обычного номера или аккаунта мессенджера, неофициально. У каждого мессенджера она своя. Какая версия стоит, работает ли, есть ли новая проверенная, что сейчас делает служба. Сами номера: messengers.numbers.'), scope: 'messengers', kind: 'read',
  words: mark('мост программа whatsapp версия не работает стоит обновить bridge mautrix status'), input: z.object({}), example: {}, output: page,
  run: async (_q, ctx) => view(await ctx.whole<BridgesPage>('GET', '/bridges')),
});
registerOperation({
  id: 'bridges.look', title: mark('Узнать о новых версиях мостов'), about: mark('Спрашивает список проверенных версий прямо сейчас, там же, где и новые версии CRM. О компании ничего не отправляется.'), scope: 'messengers', kind: 'write', own: true,
  words: mark('проверить обновление моста новая версия check bridge updates'), input: z.object({}), example: {}, output: page,
  run: async (_q, ctx) => view(await ctx.whole<BridgesPage>('POST', '/bridges/look', {})),
});
registerOperation({
  id: 'bridges.install', title: mark('Поставить программу моста'), about: mark('Скачивает чужую программу у её авторов, сверяет с подписанным списком и запускает на сервере компании. Сначала расскажите человеку о риске: подключение неофициальное, и мессенджер может заблокировать номер или аккаунт навсегда. Потом номер заводят настройкой, раздел channels, а код с экрана снимает человек своим телефоном: «Настройки», «Каналы».'), scope: 'messengers', kind: 'write', effect: 'upkeep',
  words: mark('поставить мост подключить обычный номер whatsapp установить программу install bridge'), input: z.object({ net, version }), example: { net: 'wa' }, output: asked, trace: (out, q) => ({ ask: out.id, net: q.net }), back: () => `${later()}. ${tr('Убрать: bridges.remove')}`,
  run: (q, ctx) => ask(ctx, q.net, 'install', q.version),
});
registerOperation({
  id: 'bridges.update', title: mark('Обновить программу моста'), about: mark('Связь прервётся на пару минут, остальная CRM работает. Программа и её данные сохраняются: не заработает новая версия, вернётся прежняя.'), scope: 'messengers', kind: 'write', effect: 'upkeep',
  words: mark('обновить мост новая версия whatsapp upgrade bridge'), input: z.object({ net, version }), example: { net: 'wa' }, output: asked, trace: (out, q) => ({ ask: out.id, net: q.net }), back: () => `${later()}. ${tr('Вернуть прежнюю версию: bridges.back')}`,
  run: (q, ctx) => ask(ctx, q.net, 'update', q.version),
});
registerOperation({
  id: 'bridges.back', title: mark('Вернуть прежнюю версию моста'), about: mark('Номера остаются подключены, переписка не меняется. Можно, пока в bridges.state есть previous.'), scope: 'messengers', kind: 'write', effect: 'upkeep',
  words: mark('откатить мост прежняя версия rollback bridge'), input: z.object({ net }), example: { net: 'wa' }, output: asked, trace: (out, q) => ({ ask: out.id, net: q.net }), back: later,
  run: (q, ctx) => ask(ctx, q.net, 'back'),
});
registerOperation({
  id: 'bridges.run', title: mark('Включить, перезапустить или остановить мост'), about: mark('Остановленный мост сообщений не принимает и не отправляет, но номера остаются подключены. Перезапуск помогает, когда в bridges.state стоит down.'), scope: 'messengers', kind: 'write',
  words: mark('перезапустить мост включить остановить restart start stop bridge'), input: z.object({ net, do: z.enum(['start', 'restart', 'stop']).describe('start: включить, restart: перезапустить, stop: остановить') }), example: { net: 'wa', do: 'restart' }, output: asked, trace: (out, q) => ({ ask: out.id, net: q.net, do: q.do }), back: later,
  run: (q, ctx) => ask(ctx, q.net, q.do),
});
registerOperation({
  id: 'bridges.remove', title: mark('Убрать программу моста'), about: mark('Стирает программу и её данные с сервера. Сначала отключите все номера, которые через неё работают. Переписка остаётся в CRM.'), scope: 'messengers', kind: 'write', effect: 'upkeep',
  words: mark('удалить мост убрать программу uninstall bridge'), input: z.object({ net }), example: { net: 'wa' }, output: asked, trace: (out, q) => ({ ask: out.id, net: q.net }), back: () => tr('Понадобится снова: bridges.install'),
  run: (q, ctx) => ask(ctx, q.net, 'remove'),
});
