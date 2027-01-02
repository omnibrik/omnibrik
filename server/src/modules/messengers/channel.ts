// Мессенджеры с обычного номера или аккаунта: каждой сети свой канал переписки и своё подключение. Правила «по одному» держит ядро, связь держит мост.
import { mark, tr } from '@crm/shared/i18n';
import { NUMBER_FIELDS, NUMBER_STATES, numberFields } from '@crm/shared/messengers';
import type { AccountFact, ConnectField } from '@crm/shared/talk';
import { accountWorks, type Account } from '../../core/accounts.ts';
import { ChannelError, registerChannel } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { bridgesOff, doorOf } from '../bridges/state.ts';
import { tail } from './kit.ts';
import { leaveNumber } from './login.ts';
import { NETS, type Net } from './nets/index.ts';
import { ahead, askStates, bridgeWorks, countNumbers, findNumber, holds, isHeld, setState, tellNeeds, viewOf } from './numbers.ts';
import { forgetPeople } from './people.ts';
import { asking } from './rooms.ts';
import { act, send } from './send.ts';
import { isShutChat, PERSONAL } from './skip.ts';

const fields = (net: Net): ConnectField[] => numberFields(net.id).map((id) => ({
  id, name: NUMBER_FIELDS[id].name, hint: NUMBER_FIELDS[id].hint, options: [], pattern: Object.keys(NUMBER_FIELDS[id].options).join('|'), wrong: mark('Такого ответа нет'),
}));

/** Вошёл ли номер, знает мост: спрашиваем его, а не верим прежней записи. */
async function check(sql: Sql, net: Net, a: Account): Promise<void> {
  const n = await findNumber(sql, a.id);
  if (!n?.own || n.state === 'new') throw new ChannelError(net.words.enterFirst());
  // Ограничение, о котором мост не знает, снимает только эта проверка: правду скажет следующая отправка.
  if (isHeld(n)) await setState(sql, n.id, 'wait', null);
  const door = await doorOf(net.id);
  if (door && (await bridgeWorks(net))) await askStates(sql, net, door);
  const now = viewOf((await findNumber(sql, a.id))!, await bridgeWorks(net), 0);
  if (now.state !== 'on') throw new ChannelError(now.why ?? tr(NUMBER_STATES[now.state]));
}
/** Мост на этом сервере не поставить, и ждать нечего: такое бывает, когда базу перенесли в другое место. В пробной копии наружу и так ничего не уходит, а о запрете хозяина сервера скажет ядро. */
async function shut(db: Db, net: Net, contactId: string): Promise<string | null> {
  const off = bridgesOff();
  if (off && off.id !== 'copy' && off.id !== 'closed') return net.words.away();
  return (await isShutChat(db, contactId)) ? tr(PERSONAL) : notYet(db, net, contactId);
}
/** Сервис попросил не писать незнакомым, а с этим человеком ещё не говорили: до срока сообщение всё равно не ушло бы. */
async function notYet(db: Db, net: Net, contactId: string): Promise<string | null> {
  if (!net.words.cold) return null;
  const [x] = await db<{ until: Date }[]>`select n.cold_until as until from contacts c join messenger_accounts n on n.account_id::text = c.account where c.id = ${contactId} and n.cold_until > now()
    and not exists (select 1 from client_messages m where m.contact_id = c.id and (m.incoming or m.status in ('sent', 'delivered', 'read')))`;
  return x ? net.words.cold.why(x.until) : null;
}
/** Человек написал впервые, и его чат ещё в «Запросах». Ответ сам переводит его в обычные: об этом нужно знать заранее. */
const asked = async (db: Db, contactId: string): Promise<string | null> =>
  (await db`select 1 from contacts c join messenger_rooms r on r.account_id::text = c.account and r.chat = c.address where c.id = ${contactId} and ${asking(db)} limit 1`).length ? tr('Запрос на переписку. Ответите, и он будет принят') : null;
/** То же для списка диалогов: в каких из них чат ещё не принят. */
const askedIn = async (db: Db, net: Net, ids: string[]): Promise<string[]> =>
  (await db<{ id: string }[]>`select distinct c.dialog_id as id from contacts c join messenger_rooms r on r.account_id::text = c.account and r.chat = c.address where c.dialog_id = any(${ids}::uuid[]) and c.channel = ${net.channel} and ${asking(db)}`).map((x) => x.id);
async function facts(db: Db, net: Net, a: Account): Promise<AccountFact[]> {
  const n = await findNumber(db, a.id);
  const [last] = await db<{ at: Date | null }[]>`select max(last_in_at) as at from contacts where channel = ${net.channel} and account = ${a.account}`;
  return n?.own ? [{ name: net.words.own(), text: [n.title, n.nick && `@${n.nick}`, n.phone && `+${n.phone}`].filter(Boolean).join(', ') || tail(n.own) }, ...(last?.at ? [] : [{ name: tr('Сообщения'), text: tr('Пока ни одного') }])] : [];
}

const open = (sql: Sql, net: Net): void => registerChannel({
  id: net.channel, ...net.face, ...(net.bare ? { apart: true } : {}), note: mark('неофициально'), address: 'id', oneByOne: true,
  act: (x) => act(sql, net, x), send: (m) => send(sql, net, m), alive: (db, id) => holds(db, net, id), shut: (db, id) => shut(db, net, id), ...(net.requests ? { hint: asked, asks: (db, ids) => askedIn(db, net, ids) } : {}),
  firstWait: async (db, id) => { const until = (await findNumber(db, id))?.cold_until ?? null; return (ahead(until) && net.words.cold?.why(until)) || null; },
  connect: {
    fields: fields(net), obstacle: () => bridgesOff()?.text ?? null, check: (_sql, a) => check(sql, net, a), facts: (db, a) => facts(db, net, a),
    options: async () => Object.fromEntries(numberFields(net.id).map((id) => [id, Object.entries(NUMBER_FIELDS[id].options).map(([value, label]) => ({ value, label: tr(label) }))])),
    // Строки в messenger_accounts может и не быть: подключение из файла настройки или от ИИ-агента, в которое ещё не входили.
    blank: async (db, a) => !(await db`select 1 from messenger_accounts where account_id = ${a.id} and own <> '' union all select 1 from contacts where channel = ${a.channel} and account = ${a.account} limit 1`).length,
    // Поменялись только правила самого номера: связь прежняя, и проверять её заново незачем.
    changed: async (tx, a) => { const n = await findNumber(tx, a.id); if (n?.state === 'on') await accountWorks(tx, a); },
    off: async (_sql, a) => {
      const n = await findNumber(sql, a.id);
      if (n?.own && n.state !== 'new') await leaveNumber(sql, net, a.id);
      // Без номеров и контакты телефона держать незачем.
      if (!(await countNumbers(sql, net)).all) await forgetPeople(sql, net);
      await tellNeeds(sql, net);
    },
  },
});
export const openNumbers = (sql: Sql): void => { for (const net of NETS) open(sql, net); };
