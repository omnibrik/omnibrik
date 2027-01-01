// Страница «Каналы»: вход номера, выход, список «Личное». Завести номер, назвать, открыть и отключить можно теми же маршрутами, что и остальные подключения: /channels/accounts.
import { toSVG } from 'bwip-js/node';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import { AGREEMENTS, type AddedPersonal, type MessengersPage, type NumberView, type PersonalChat, type PhoneContact } from '@crm/shared/messengers';
import { config } from '../../config.ts';
import { need } from '../../core/access.ts';
import { tell } from '../../core/bus.ts';
import { getChannel, offLimits } from '../../core/channels.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { bridgesOff, doorOf } from '../bridges/state.ts';
import { atomic } from '../engine/run.ts';
import { addressCover } from '../guard/address.ts';
import { openDialog } from '../talk/dialogs.ts';
import { isReady } from './bridge.ts';
import { CHANNEL, NET } from './kit.ts';
import { leaveNumber } from './login.ts';
import { allNumbers, bridgeWorks, findNumber, GOING, numbersChanged, tellNeeds, viewOf, type Login, type Num } from './numbers.ts';
import { addDialog, addPersonal, addPhones, findContacts, personalOf, phonesOf, takeBack, teach } from './skip.ts';

const SIGN = mark('Код входа открывает весь номер, поэтому снимает его человек своим телефоном, прочитав предупреждение.');
const LEAVE = mark('Выход проверяют в самом телефоне, в «Связанных устройствах». Отключить подключение можно настройкой, раздел channels.');
const PRIVATE = mark('С кем из личных знакомых переписку не брать, решает тот, чей это телефон.');
coverRoutes(
  [{ human: SIGN }, 'POST /messengers/:id/login', 'DELETE /messengers/:id/login'],
  [{ human: LEAVE }, 'POST /messengers/:id/logout'],
  [{ human: PRIVATE }, 'POST /messengers/:id/personal', 'DELETE /messengers/:id/personal/:skip', 'POST /messengers/personal'],
);

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const phones = z.array(z.string().trim().max(60)).max(200);

export default async function routes(app: FastifyInstance) {
  const { sql } = app;
  const fresh = { config: { fresh: true } };

  const numberAt = async (db: Db, params: unknown): Promise<Num> => {
    const n = await findNumber(db, read(one, params).id);
    if (!n || n.archived_at) throw missing('Такого подключения больше нет');
    return n;
  };
  /** Вход и выход возможны только там, где мост вообще бывает. */
  const needBridge = (): void => {
    if (config.sandbox) throw bad('В пробной копии наружу ничего не отправляется');
    const no = offLimits(getChannel(CHANNEL)) ?? bridgesOff()?.text;
    if (no) throw bad(no);
  };
  const counts = async (): Promise<Map<string, number>> => new Map((await sql<{ id: string; n: number }[]>`select account_id as id, count(*)::int as n from messenger_skip where kind = 'personal' and (name <> '' or phone <> '') group by 1`).map((x) => [x.id, x.n]));

  app.get('/messengers', async (req): Promise<MessengersPage> => {
    need(req, 'settings');
    const [list, works, personal] = [await allNumbers(sql), await bridgeWorks(), await counts()];
    return { numbers: list.map((n) => viewOf(n, works, personal.get(n.id) ?? 0)) };
  });
  /** Здесь есть и картинка кода. Её видит только тот, кто начал вход: код открывает весь номер. */
  app.get('/messengers/:id', async (req, reply): Promise<NumberView> => {
    const u = need(req, 'settings');
    void reply.header('cache-control', 'no-store');
    const n = await numberAt(sql, req.params);
    const l = n.login;
    const qr = l?.step === 'qr' && l.data && l.by === u.id ? toSVG({ bcid: 'qrcode', text: l.data, scale: 4 }) : undefined;
    return viewOf(n, await bridgeWorks(), (await counts()).get(n.id) ?? 0, qr);
  });
  app.post('/messengers/:id/login', fresh, async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ agree: z.number().int(), personal: phones.default([]) }), req.body);
    const n = await numberAt(sql, req.params);
    needBridge();
    const { version } = AGREEMENTS[CHANNEL];
    if (b.agree !== version) throw bad('Предупреждение изменилось. Прочитайте его заново и согласитесь', { agree: 'Нужно новое согласие' });
    const list = await phonesOf(sql, b.personal, 'personal');
    const door = await doorOf(NET);
    if (!door || !(await isReady(door))) throw conflict(tr('Программа моста не отвечает. Запустите её на этой странице и покажите код ещё раз'));
    await atomic(sql, async (tx) => {
      await tx`insert into messenger_accounts (account_id, net) values (${n.id}, ${NET}) on conflict do nothing`;
      const [m] = await tx<{ login: Login | null; state: string; phone: string }[]>`select login, state, phone from messenger_accounts where account_id = ${n.id} for update`;
      if (m.login && GOING.includes(m.login.step) && m.login.by !== u.id) {
        const [who] = await tx<{ name: string }[]>`select name from users where id = ${m.login.by}`;
        throw conflict(tr('Этот номер уже подключает {name}', { name: who?.name ?? '' }));
      }
      if (m.phone && (m.state === 'on' || m.state === 'wait')) throw conflict(tr('Номер уже подключён'));
      const login: Login = { step: 'starting', by: u.id, startedAt: new Date().toISOString() };
      await tx`update messenger_accounts set login = ${tx.json(login as never)}, agreed_version = ${version}, agreed_by = ${u.id}, agreed_at = now() where account_id = ${n.id}`;
      await addPhones(tx, n, list, u.id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'channel', entityId: n.id, title: n.name, data: { fields: ['auth'] } });
      await numbersChanged(tx);
      await tell(tx, 'messengers');
    });
    return { ok: true };
  });
  app.delete('/messengers/:id/login', async (req) => {
    need(req, 'settings');
    const n = await numberAt(sql, req.params);
    await atomic(sql, async (tx) => {
      const [m] = await tx<{ login: Login | null }[]>`select login from messenger_accounts where account_id = ${n.id} for update`;
      if (!m?.login || !GOING.includes(m.login.step)) return;
      await tx`update messenger_accounts set login = ${tx.json({ step: 'canceled', by: m.login.by, startedAt: m.login.startedAt })} where account_id = ${n.id}`;
      await numbersChanged(tx);
      await tell(tx, 'messengers');
    });
    return { ok: true };
  });
  app.post('/messengers/:id/logout', fresh, async (req): Promise<{ clean: boolean; text: string }> => {
    const u = need(req, 'settings');
    const n = await numberAt(sql, req.params);
    needBridge();
    if (!n.phone) throw bad('В этот номер ещё не входили');
    const clean = await leaveNumber(sql, n.id);
    await audit(sql, { userId: u.id, action: 'disable', entity: 'channel', entityId: n.id, title: n.name });
    await tellNeeds(sql);
    return { clean, text: clean ? tr('Номер отключён от CRM') : tr('CRM не смогла убедиться, что номер вышел. Удалите её сами: в WhatsApp на телефоне, «Связанные устройства»') };
  });

  // ——— «Личное» ———

  /** Мост узнаёт о запретах сразу, а служба из своего файла: после переустановки моста они останутся. */
  const teachAll = async (word: 'deny' | 'allow', n: Num, chats: string[]): Promise<void> => {
    await numbersChanged(sql);
    if (config.sandbox) return;
    const door = await doorOf(NET);
    if (door && n.phone) await teach(door, word, chats, n.phone);
    await tellNeeds(sql);
  };
  app.get('/messengers/:id/personal', async (req): Promise<PersonalChat[]> => {
    const u = need(req, 'settings');
    return personalOf(sql, (await numberAt(sql, req.params)).id, await addressCover(sql, u));
  });
  app.get('/messengers/:id/contacts', async (req): Promise<PhoneContact[]> => {
    const u = need(req, 'settings');
    const n = await numberAt(sql, req.params);
    return findContacts(sql, n, read(z.object({ q: z.string().max(100).default('') }), req.query).q, await addressCover(sql, u));
  });
  app.post('/messengers/:id/personal', async (req): Promise<AddedPersonal> => {
    const u = need(req, 'settings');
    const b = read(z.object({ phones: phones.optional(), contacts: z.array(z.string().max(200)).max(200).optional(), wipe: z.boolean().optional() }), req.body);
    const n = await numberAt(sql, req.params);
    const { added, chats, known } = await addPersonal(sql, n, b, u.id);
    if (known) {
      const cover = await addressCover(sql, u);
      return { added, known: known.map((c) => { const { name, label, phone } = cover.contact({ ...c, channel: CHANNEL, address: '', phone: c.phone ? `+${c.phone}` : '' }); return { name: name || label, phone }; }) };
    }
    await audit(sql, { userId: u.id, action: b.wipe ? 'delete' : 'change', entity: 'channel', entityId: n.id, title: n.name, data: { fields: ['personal'] } });
    await teachAll('deny', n, chats);
    return { added };
  });
  app.delete('/messengers/:id/personal/:skip', async (req) => {
    const u = need(req, 'settings');
    const n = await numberAt(sql, req.params);
    const { skip } = read(z.object({ id: uuid, skip: uuid }), req.params);
    const chats = await atomic(sql, (tx) => takeBack(tx, n.id, skip));
    if (!chats) throw missing('В списке этого чата уже нет');
    await audit(sql, { userId: u.id, action: 'change', entity: 'channel', entityId: n.id, title: n.name, data: { fields: ['personal'] } });
    await teachAll('allow', n, chats);
    return { ok: true };
  });
  /** «Убрать из CRM и больше не брать» из самого диалога. */
  app.post('/messengers/personal', async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ dialogId: uuid, wipe: z.boolean() }), req.body);
    const done = await atomic(sql, async (tx) => {
      await openDialog(tx, u, b.dialogId, true);
      const list = await tx<{ account: string; address: string }[]>`select account, address from contacts where dialog_id = ${b.dialogId} and channel = ${CHANNEL}`;
      if (!list.length) throw bad('В этом диалоге нет чатов из WhatsApp, подключённого через мост');
      const out: { n: Num; chats: string[] }[] = [];
      for (const c of list) {
        const n = await findNumber(tx, c.account);
        // Писали первыми, и настоящего чата у этого адреса ещё нет.
        if (n) out.push({ n, chats: (await addDialog(tx, n, c.address.startsWith('phone:') ? `${c.address.slice(6)}@s.whatsapp.net` : c.address, { wipe: b.wipe, userId: u.id })).chats });
      }
      await audit(tx, { userId: u.id, action: b.wipe ? 'delete' : 'archive', entity: 'dialog', entityId: b.dialogId });
      return out;
    });
    for (const { n, chats } of done) if (!n.archived_at) await teachAll('deny', n, chats);
    return { ok: true };
  });
}
