// Мессенджеры с обычного номера или аккаунта компании через мост, отдельную чужую программу: у каждой сети свой. Ставит и держит её служба (modules/bridges и deploy), здесь только переписка.
// Единственное место, которое говорит с мостом на его языке. Файлы миграций: 1017, 1018.
//   nets чем сети отличаются друг от друга, kit слова протокола, bridge запросы к мосту, serve сокет CRM, rooms чаты, take приём, media вложения, people люди, send отправка, skip кого не берём, numbers связь номеров, login вход и выход, ops для ИИ-агента
import type { FastifyInstance } from 'fastify';
import { hear } from '../../core/bus.ts';
import { everySecond } from '../../core/events.ts';
import { numbersIn } from '../bridges/state.ts';
import { openNumbers } from './channel.ts';
import { loginsIdle } from './login.ts';
import { NETS } from './nets/index.ts';
import { countNumbers } from './numbers.ts';
import './ops.ts';
import routes from './routes.ts';
import { forgetTyping } from './send.ts';
import { closeLines, messengersTick, nudge } from './serve.ts';

hear('messengers', nudge, { again: true });

export default async function messengers(app: FastifyInstance) {
  openNumbers(app.sql);
  for (const net of NETS) numbersIn.set(net.id, (db) => countNumbers(db, net));
  everySecond(messengersTick);
  app.addHook('onClose', async () => {
    forgetTyping();
    await closeLines(app.sql);
    await loginsIdle();
  });
  await routes(app);
}
