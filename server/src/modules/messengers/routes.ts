// Страница «Каналы»: вход номера, выход, список «Личное». Завести номер, назвать, открыть и отключить можно теми же маршрутами, что и остальные подключения: /channels/accounts.
import { toSVG } from 'bwip-js/node';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mark } from '@crm/shared/i18n';
import { AGREEMENTS, type AddedPersonal, type MessengersPage, type NumberView, type PersonalChat, type PhoneContact, type PulledChat, type PullPlace } from '@crm/shared/messengers';
import { config } from '../../config.ts';
import { me, need, needInbox } from '../../core/access.ts';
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
import { answer, leaveNumber, stopLogin } from './login.ts';
import { channels, NETS, type Net } from './nets/index.ts';
import { ahead, allNumbers, bridgeWorks, findNumber, isGoing, numbersChanged, priorOf, tellNeeds, viewOf, type Login, type Num } from './numbers.ts';
import { looked, pullChat, pullPlaces } from './requests.ts';
import { addDialog, addPeople, addPersonal, findContacts, peopleIn, personalOf, takeBack, teach } from './skip.ts';

const SIGN = mark('Код входа открывает весь номер, поэтому снимает его и вписывает пароль человек, прочитав предупреждение.');
const LEAVE = mark('Выход проверяют в самом телефоне, в списке устройств. Отключить подключение можно настройкой, раздел channels.');
const PULL = mark('Каждый поиск это запрос к сервису от имени аккаунта компании, поэтому ищет человек, который знает, кого ждёт.');
const PRIVATE = mark('С кем из личных знакомых переписку не брать, решает тот, чей это телефон.');
coverRoutes(
  [{ human: SIGN }, 'POST /messengers/:id/agree', 'POST /messengers/:id/login', 'POST /messengers/:id/login/step', 'DELETE /messengers/:id/login'],
  [{ human: LEAVE }, 'POST /messengers/:id/logout'],
  [{ human: PULL }, 'POST /messengers/:id/pull', 'POST /messengers/:id/checked'],
  [{ human: PRIVATE }, 'POST /messengers/:id/personal', 'DELETE /messengers/:id/personal/:skip', 'POST /messengers/personal'],
);

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const people = z.array(z.string().trim().max(60)).max(200);

export default async function routes(app: FastifyInstance) {
  const { sql } = app;
  const fresh = { config: { fresh: true } };

  const numberAt = async (db: Db, params: unknown): Promise<Num> => {
    const n = await findNumber(db, read(one, params).id);
    if (!n || n.archived_at) throw missing('Такого подключения больше нет');
    return n;
  };
  /** Вход и выход возможны только там, где мост вообще бывает. */
  const needBridge = (net: Net): void => {
    if (config.sandbox) throw bad('В пробной копии наружу ничего не отправляется');
    const no = offLimits(getChannel(net.channel)) ?? bridgesOff()?.text;
    if (no) throw bad(no);
  };
  const needAgree = (n: Num, version: number): void => {
    if (version !== AGREEMENTS[n.channel].version) throw bad('Предупреждение изменилось. Прочитайте его заново и согласитесь', { agree: 'Нужно новое согласие' });
  };
  const counts = async (): Promise<Map<string, number>> => new Map((await sql<{ id: string; n: number }[]>`select account_id as id, count(*)::int as n from messenger_skip where kind = 'personal' and (name <> '' or phone <> '' or nick <> '') group by 1`).map((x) => [x.id, x.n]));

  app.get('/messengers', async (req): Promise<MessengersPage> => {
    need(req, 'settings');
    const [list, works, personal] = [await allNumbers(sql), new Map(await Promise.all(NETS.map(async (net) => [net, await bridgeWorks(net)] as const))), await counts()];
    return { numbers: list.map((n) => viewOf(n, !!works.get(n.net), personal.get(n.id) ?? 0)) };
  });
  /** Картинку кода и поля входа видит только тот, кто его начал: код открывает весь номер. */
  const shownTo = async (n: Num, userId: string): Promise<NumberView> => {
    const l = n.login;
    const own = l?.by === userId ? { qr: l.step === 'qr' && l.data ? toSVG({ bcid: 'qrcode', text: l.data, scale: 4 }) : undefined } : undefined;
    return viewOf(n, await bridgeWorks(n.net), (await counts()).get(n.id) ?? 0, own);
  };
  app.get('/messengers/:id', async (req, reply): Promise<NumberView> => {
    const u = need(req, 'settings');
    void reply.header('cache-control', 'no-store');
    return shownTo(await numberAt(sql, req.params), u.id);
  });
  /** Согласие записываем сразу, а не вместе с кодом: между ними ставят программу моста и ищут ключи, и вернуться могут хоть завтра. Само оно ничего не открывает: код всё равно попросит пароль сотрудника. */
  app.post('/messengers/:id/agree', async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ agree: z.number().int() }), req.body);
    const n = await numberAt(sql, req.params);
    needAgree(n, b.agree);
    await atomic(sql, async (tx) => {
      await tx`insert into messenger_accounts (account_id, net, agreed_version, agreed_by, agreed_at) values (${n.id}, ${n.net.id}, ${b.agree}, ${u.id}, now()) on conflict (account_id) do update set agreed_version = excluded.agreed_version, agreed_by = excluded.agreed_by, agreed_at = excluded.agreed_at`;
      await tell(tx, 'messengers');
    });
    return { ok: true };
  });
  app.post('/messengers/:id/login', fresh, async (req) => {
    const u = need(req, 'settings');
    const b = read(z.object({ agree: z.number().int(), personal: people.default([]) }), req.body);
    const n = await numberAt(sql, req.params);
    const { net } = n;
    needBridge(net);
    needAgree(n, b.agree);
    // Отказов подряд было много: ещё одну попытку сервис принял бы за взлом.
    if (net.words.rest && ahead(n.rest_until)) throw conflict(net.words.rest(n.rest_until));
    const list = await peopleIn(sql, net, b.personal, 'personal');
    const door = await doorOf(net.id);
    if (!door || !(await isReady(door))) throw conflict(net.words.noBridge());
    await atomic(sql, async (tx) => {
      await tx`insert into messenger_accounts (account_id, net) values (${n.id}, ${net.id}) on conflict do nothing`;
      const [m] = await tx<{ login: Login | null; state: string; own: string; since: Date | null }[]>`select login, state, own, since from messenger_accounts where account_id = ${n.id} for update`;
      if (isGoing(m.login) && m.login.by !== u.id) {
        const [who] = await tx<{ name: string }[]>`select name from users where id = ${m.login.by}`;
        throw conflict(net.words.busy(who?.name ?? ''));
      }
      if (m.own && (m.state === 'on' || m.state === 'wait')) throw conflict(net.words.already());
      // Мост признался, что чаты с кодами входа у него не закрыты: об этом помнит и следующий вход, в какой бы аккаунт ни входили.
      const [{ open }] = await tx<{ open: string | null }[]>`select max(login ->> 'open') as open from messenger_accounts where net = ${net.id}`;
      const prior = priorOf(net, m.login);
      const login: Login = { step: 'starting', by: u.id, startedAt: new Date().toISOString(), ...(open ? { open } : {}), ...(m.own && m.since ? { lost: m.since.toISOString() } : {}), ...(prior ? { prior } : {}) };
      await tx`update messenger_accounts set login = ${tx.json(login as never)}, agreed_version = ${b.agree}, agreed_by = ${u.id}, agreed_at = now() where account_id = ${n.id}`;
      await addPeople(tx, n, list, u.id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'channel', entityId: n.id, title: n.name, data: { fields: ['auth'] } });
      await numbersChanged(tx);
      await tell(tx, 'messengers');
    });
    return { ok: true };
  });
  /** Ответ на вопрос моста: пароль, код или «назад». Свежий пароль CRM спросили в начале входа. Сами ответы нигде не остаются: login.ts. */
  app.post('/messengers/:id/login/step', async (req, reply): Promise<NumberView> => {
    const u = need(req, 'settings');
    void reply.header('cache-control', 'no-store');
    const b = read(z.object({ key: z.string().max(200), values: z.record(z.string().max(100), z.string().max(500)).optional(), back: z.literal(true).optional() }), req.body);
    const n = await numberAt(sql, req.params);
    needBridge(n.net);
    const door = await doorOf(n.net.id);
    if (!door) throw conflict(n.net.words.noBridge());
    await answer({ sql, net: n.net, door, id: n.id }, u.id, b);
    return shownTo(await numberAt(sql, req.params), u.id);
  });
  app.delete('/messengers/:id/login', async (req) => {
    need(req, 'settings');
    const n = await numberAt(sql, req.params);
    await stopLogin(sql, n.net, n.id);
    return { ok: true };
  });
  app.post('/messengers/:id/logout', fresh, async (req): Promise<{ clean: boolean; text: string }> => {
    const u = need(req, 'settings');
    const n = await numberAt(sql, req.params);
    const { net } = n;
    needBridge(net);
    if (!n.own) throw bad(net.words.neverIn());
    const clean = await leaveNumber(sql, net, n.id);
    await audit(sql, { userId: u.id, action: 'disable', entity: 'channel', entityId: n.id, title: n.name });
    await tellNeeds(sql, net);
    return { clean, text: clean ? net.words.left() : net.words.unsure() };
  });

  // ——— «Запросы» ———

  app.get('/messengers/pull', async (req): Promise<PullPlace[]> => pullPlaces(sql, needInbox(req).access));
  /** Аккаунт, который этому сотруднику открыт. Настройки ему для этого не нужны. */
  const pullAt = async (req: FastifyRequest): Promise<{ n: Num; many: boolean }> => {
    const { access } = needInbox(req);
    const n = await numberAt(sql, req.params);
    const places = await pullPlaces(sql, access);
    if (!places.some((x) => x.id === n.id)) throw missing('Такого подключения больше нет');
    return { n, many: places.length > 1 };
  };
  app.post('/messengers/:id/pull', async (req): Promise<PulledChat> => {
    const { n, many } = await pullAt(req);
    if (config.sandbox) throw bad('В пробной копии наружу ничего не отправляется');
    const r = await pullChat(sql, n, read(z.object({ nick: z.string().trim().min(1, 'Впишите @имя').max(200) }), req.body).nick, many);
    // Кого искали, не пишем: переписку по этой записи найдёт только тот, кому она открыта.
    if (!r.known) await audit(sql, { userId: me(req).id, action: 'pull', entity: 'dialog', entityId: r.dialogId, title: n.name });
    return r;
  });
  app.post('/messengers/:id/checked', async (req) => {
    const { n } = await pullAt(req);
    // Сигнал снимается сразу у всех: кто это сделал, должно остаться.
    if (await looked(sql, n.id)) await audit(sql, { userId: me(req).id, action: 'look', entity: 'channel', entityId: n.id, title: n.name });
    return { ok: true };
  });

  // ——— «Личное» ———

  /** Мост узнаёт о запретах сразу, а служба из своего файла: после переустановки моста они останутся. */
  const teachAll = async (word: 'deny' | 'allow', n: Num, chats: string[]): Promise<void> => {
    await numbersChanged(sql);
    if (config.sandbox) return;
    const door = await doorOf(n.net.id);
    if (door && n.own) await teach(n.net, door, word, chats, n.own);
    await tellNeeds(sql, n.net);
  };
  app.get('/messengers/:id/personal', async (req): Promise<PersonalChat[]> => {
    const u = need(req, 'settings');
    return personalOf(sql, await numberAt(sql, req.params), await addressCover(sql, u));
  });
  app.get('/messengers/:id/contacts', async (req): Promise<PhoneContact[]> => {
    const u = need(req, 'settings');
    const n = await numberAt(sql, req.params);
    return findContacts(sql, n, read(z.object({ q: z.string().max(100).default('') }), req.query).q, await addressCover(sql, u));
  });
  app.post('/messengers/:id/personal', async (req): Promise<AddedPersonal> => {
    const u = need(req, 'settings');
    const b = read(z.object({ phones: people.optional(), nicks: people.optional(), contacts: z.array(z.string().max(200)).max(200).optional(), wipe: z.boolean().optional() }), req.body);
    const n = await numberAt(sql, req.params);
    const { added, chats, known } = await addPersonal(sql, n, b, u.id);
    if (known) {
      const cover = await addressCover(sql, u);
      return { added, known: known.map((c) => { const { name, label, phone } = cover.contact({ ...c, channel: n.channel, address: '', phone: c.phone ? `+${c.phone}` : '' }); return { name: name || label, phone }; }) };
    }
    await audit(sql, { userId: u.id, action: b.wipe ? 'delete' : 'change', entity: 'channel', entityId: n.id, title: n.name, data: { fields: ['personal'] } });
    await teachAll('deny', n, chats);
    return { added };
  });
  app.delete('/messengers/:id/personal/:skip', async (req) => {
    const u = need(req, 'settings');
    const n = await numberAt(sql, req.params);
    const { skip } = read(z.object({ id: uuid, skip: uuid }), req.params);
    const chats = await atomic(sql, (tx) => takeBack(tx, n, skip));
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
      const list = await tx<{ account: string; address: string }[]>`select account, address from contacts where dialog_id = ${b.dialogId} and channel = any(${channels()})`;
      if (!list.length) throw bad('В этом диалоге нет чатов, подключённых через мост');
      const out: { n: Num; chats: string[] }[] = [];
      for (const c of list) {
        const n = await findNumber(tx, c.account);
        if (n) out.push({ n, chats: (await addDialog(tx, n, c.address, { wipe: b.wipe, userId: u.id })).chats });
      }
      await audit(tx, { userId: u.id, action: b.wipe ? 'delete' : 'archive', entity: 'dialog', entityId: b.dialogId });
      return out;
    });
    for (const { n, chats } of done) if (!n.archived_at) await teachAll('deny', n, chats);
    return { ok: true };
  });
}
