// WhatsApp с обычного номера: канал переписки и его подключение. Правила «по одному» держит ядро, связь держит мост.
import { mark, tr } from '@crm/shared/i18n';
import { NUMBER_FIELDS, NUMBER_STATES } from '@crm/shared/messengers';
import type { AccountFact, ConnectField } from '@crm/shared/talk';
import { accountWorks, type Account } from '../../core/accounts.ts';
import { ChannelError, registerChannel } from '../../core/channels.ts';
import type { Db, Sql } from '../../db.ts';
import { bridgesOff, doorOf } from '../bridges/state.ts';
import { CHANNEL, MAX_FILE, NET } from './kit.ts';
import { leaveNumber } from './login.ts';
import { askStates, bridgeWorks, countNumbers, findNumber, holds, tellNeeds, viewOf } from './numbers.ts';
import { forgetPeople } from './people.ts';
import { act, send } from './send.ts';
import { isShutChat, PERSONAL } from './skip.ts';

const fields = (): ConnectField[] => (Object.keys(NUMBER_FIELDS) as (keyof typeof NUMBER_FIELDS)[]).map((id) => ({
  id, name: NUMBER_FIELDS[id].name, hint: NUMBER_FIELDS[id].hint, options: [], pattern: Object.keys(NUMBER_FIELDS[id].options).join('|'), wrong: mark('Такого ответа нет'),
}));

/** Вошёл ли номер, знает мост: спрашиваем его, а не верим прежней записи. */
async function check(sql: Sql, a: Account): Promise<void> {
  const n = await findNumber(sql, a.id);
  if (!n?.phone || n.state === 'new') throw new ChannelError(tr('Номер ещё не подключён. Войдите в него на странице «Каналы»'));
  const door = await doorOf(NET);
  if (door && (await bridgeWorks())) await askStates(sql, door);
  const now = viewOf((await findNumber(sql, a.id))!, await bridgeWorks(), 0);
  if (now.state !== 'on') throw new ChannelError(now.why ?? tr(NUMBER_STATES[now.state]));
}
/** Мост на этом сервере не поставить, и ждать нечего: такое бывает, когда базу перенесли в другое место. В пробной копии наружу и так ничего не уходит, а о запрете хозяина сервера скажет ядро. */
async function shut(db: Db, contactId: string): Promise<string | null> {
  const off = bridgesOff();
  if (off && off.id !== 'copy' && off.id !== 'closed') return tr('Этот номер здесь не работает. Напишите с телефона или спросите администратора');
  return (await isShutChat(db, contactId)) ? tr(PERSONAL) : null;
}
async function facts(db: Db, a: Account): Promise<AccountFact[]> {
  const n = await findNumber(db, a.id);
  const [last] = await db<{ at: Date | null }[]>`select max(last_in_at) as at from contacts where channel = ${CHANNEL} and account = ${a.account}`;
  return n?.phone ? [{ name: tr('Номер'), text: `+${n.phone}` }, ...(last?.at ? [] : [{ name: tr('Сообщения'), text: tr('Пока ни одного') }])] : [];
}

export function openNumbers(sql: Sql): void {
  registerChannel({
    id: CHANNEL, name: 'WhatsApp', note: mark('неофициально'), icon: 'message-circle', address: 'id', oneByOne: true, first: true, firstBy: 'phone', limits: { text: 65_536, files: 10, fileSize: MAX_FILE }, voice: ['audio/ogg'], atOnce: 4,
    acts: { edit: 15, remove: 48 * 60, react: 0, read: 0, typing: 0 }, act: (x) => act(sql, x), send: (m) => send(sql, m), alive: holds, shut,
    connect: {
      fields: fields(), obstacle: () => bridgesOff()?.text ?? null, check, facts,
      options: async () => Object.fromEntries(Object.entries(NUMBER_FIELDS).map(([id, f]) => [id, Object.entries(f.options).map(([value, label]) => ({ value, label: tr(label) }))])),
      // Поменялись только правила самого номера: связь прежняя, и проверять её заново незачем.
      changed: async (tx, a) => { const n = await findNumber(tx, a.id); if (n?.state === 'on') await accountWorks(tx, a); },
      off: async (_sql, a) => {
        const n = await findNumber(sql, a.id);
        if (n?.phone && n.state !== 'new') await leaveNumber(sql, a.id);
        // Без номеров и контакты телефона держать незачем.
        if (!(await countNumbers(sql)).all) await forgetPeople(sql);
        await tellNeeds(sql);
      },
    },
  });
}
