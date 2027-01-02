// WhatsApp с обычного номера. Мост зовёт и наш номер, и собеседника телефоном, а скрытый номер «lid-цифры».
import { createHash } from 'node:crypto';
import { mark, phrase, tr } from '@crm/shared/i18n';
import { BRIDGE_NEVER, BRIDGES } from '@crm/shared/upgrade/bridges';
import { DOMAIN, MAX_FILE, tail, type Wire } from '../kit.ts';
import type { Kind, Moved, Net, Notice } from './index.ts';

const SERVER = 's.whatsapp.net';
const SERVERS: Record<string, Kind> = { 'g.us': 'group', broadcast: 'status', newsletter: 'channel', bot: 'service' };
const PEOPLE = [SERVER, 'lid', 'hosted', 'hosted.lid'];
const phoneOf = (chat: string): string => /^(\d{5,20})@s\.whatsapp\.net$/.exec(chat)?.[1] ?? '';

/** Телефон две недели не был в сети: сервис отключит всё, что с ним связано. Мост предупреждает за двое суток. */
const ASLEEP = 'wa-phone-offline';
const OUTDATED = 'wa-client-outdated';

/** Мост объясняет отказ по-английски и для разработчиков. Здесь то, что из этого следует для человека. */
const WHY: [RegExp, () => string][] = [
  [/restricted your account/i, () => tr('WhatsApp временно не даёт этому номеру писать новым людям. Тем, кто уже писал, отвечать можно')],
  [/rate.?limit/i, () => tr('WhatsApp просит писать реже. Подождите несколько минут и нажмите «Повторить»')],
  [/not connected|not logged in|disconnected/i, () => tr('Номер в эту минуту был не на связи. Нажмите «Повторить»')],
  [/no response|time.?out|deadline/i, () => tr('WhatsApp не ответил, и неизвестно, дошло ли сообщение. Нажмите «Повторить»: если оно дошло, второго у клиента не будет')],
  [/too large/i, () => tr('Файл слишком большой для WhatsApp')],
  [/convert|unsupported|media/i, () => tr('WhatsApp не принял этот файл. Отправьте его в другом виде, например PDF или JPEG')],
  [/permission/i, () => tr('WhatsApp не разрешил это действие. Возможно, клиент заблокировал номер')],
];
/** Кому теперь открыта переписка, говорим прямо: прежние права сильнее тех, что выбрали в мастере. */
const WHO: Record<Moved, string> = {
  same: mark('Открыта она тем же, кому и раньше'),
  kept: mark('Открыта она по-прежнему тем, кому была открыта раньше, а не тем, кого вы выбрали сейчас. Поменять это можно кнопкой «Изменить» на карточке номера'),
  less: mark('Раньше её видели все, у кого есть «Входящие», а теперь только те, кого вы выбрали'),
  all: mark('Открыта она, как и раньше, всем, у кого есть «Входящие»'),
};
const ONLY = phrase('Сообщение, которое видно только в WhatsApp');
const NOT_OPENED = () => tr('WhatsApp не открыл новый чат. Напишите этому человеку с телефона');

/** Английские слова моста человеку не показываем: вместо них то, что из них следует. */
function notice(type: string, c: Wire): Notice | null | undefined {
  if (c['fi.mau.whatsapp.invite']) return { hidden: ONLY };
  if (type === 'm.sticker' || c.msgtype !== 'm.notice') return undefined;
  const body = String(c.body ?? '');
  // Дальше приходят сами снимки, каждый своим сообщением.
  if (/^Sent an album/.test(body)) return null;
  if (c['fi.mau.whatsapp.undecryptable'] && /^Decrypting/.test(body)) return { hidden: phrase('Сообщение ещё не открылось. Оно появится здесь само или останется только в телефоне') };
  const caption = /^(Failed to bridge|Old )/.test(body) ? body.split('\n\n').slice(1).join('\n\n').trim() : '';
  return { hidden: /^Failed to bridge/.test(body) ? phrase('Вложение, которое видно только в WhatsApp: оно слишком большое или не скачалось') : ONLY, caption };
}

export const wa: Net = {
  id: 'wa', channel: BRIDGES.wa.channel, bot: `@whatsappbot:${DOMAIN}`, ghost: /^@whatsapp_[^:]+:crm\.local$/,
  face: { name: BRIDGES.wa.name, icon: 'message-circle', first: true, firstBy: 'phone', limits: { text: 65_536, files: 10, fileSize: MAX_FILE }, voice: ['audio/ogg'], atOnce: 4, acts: { edit: 15, remove: 48 * 60, react: 0, read: 0, typing: 0 } },

  peerOf: (chat) => {
    const [id, server = ''] = chat.split('@');
    return `@whatsapp_${server === SERVER ? id : `${server.replace(/[^a-z]/g, '')}-${id}`}:${DOMAIN}`;
  },
  chatOf: (peer) => { const m = /^@whatsapp_(lid-)?(\d+):/.exec(peer); return m ? `${m[2]}@${m[1] ? 'lid' : SERVER}` : ''; },
  chatOfPhone: (digits) => `${digits}@${SERVER}`,
  phoneOf,
  whom: (address) => { const phone = /^phone:(\d+)$/.exec(address)?.[1] ?? phoneOf(address); return phone ? `+${phone}` : address; },
  unwanted: (x) => {
    const server = x.chat.split('@')[1] ?? '';
    if (Object.hasOwn(SERVERS, server)) return SERVERS[server];
    if (BRIDGE_NEVER.wa!.includes(x.chat)) return 'service';
    if (!x.direct) return 'group';
    if (!PEOPLE.includes(server)) return 'service';
    return x.phone === x.own || phoneOf(x.chat) === x.own ? 'self' : null;
  },
  nicks: false,
  person: (p) => {
    // Мост пишет «-», когда имени нет, а телефон со звёздочками сервис ставит вместо него: это подпись, не имя.
    const name = String(p?.displayname ?? '').trim();
    const ids = p?.['com.beeper.bridge.identifiers'];
    const tel = Array.isArray(ids) ? ids.find((x): x is string => typeof x === 'string' && /^tel:\+?\d{5,20}$/.test(x)) : undefined;
    return { name: name === '-' || name.includes('∙') ? '' : name, phone: tel?.replace(/\D/g, '') ?? '', nick: '', bot: p?.['com.beeper.bridge.is_network_bot'] === true };
  },
  unnamed: 'number',
  contacts: 'here',

  // Вход кодом по номеру не сделан намеренно: мост называет себя в нём чужим браузером.
  flow: 'qr',
  // Первый код живёт минуту, остальные пять по 20 секунд: так задано в самом мосте.
  lives: [60_000, 20_000, 20_000, 20_000, 20_000, 20_000],
  loginLife: 10 * 60_000,
  answerWait: 60_000,
  // Аккаунт просит ключ доступа, привязанный к сайту сервиса: со своей страницы его не дать.
  strange: 'passkey',
  codes: {
    'wa-temporary-ban': { state: 'limited' },
    [ASLEEP]: { state: 'on', tell: (name) => phrase('«{name}»: телефон давно не был в сети. Включите его и откройте на нём WhatsApp, иначе CRM отключится', { name }) },
    [OUTDATED]: { state: 'failed', outdated: true },
  },

  txn: (outId, part) => `3EB0${createHash('sha256').update(`${outId}:${part}`).digest('hex').slice(0, 18).toUpperCase()}`,
  fail: (info) => ({ why: WHY.find(([x]) => x.test(info))?.[1]() ?? tr('WhatsApp не принял сообщение. Подождите минуту и нажмите «Повторить»') }),
  notice,
  choices: (c) => ((c['fi.mau.whatsapp.poll']?.option_names ?? []) as unknown[]).map(String),
  given: /^(image|video|audio|file)(\.[a-z0-9]+)?$/i,

  words: {
    empty: () => tr('Номер ещё не подключён'),
    enterFirst: () => tr('Номер ещё не подключён. Войдите в него на странице «Каналы»'),
    neverIn: () => tr('В этот номер ещё не входили'),
    own: () => tr('Номер'),
    away: () => tr('Этот номер здесь не работает. Напишите с телефона или спросите администратора'),
    waits: () => tr('Связь с номером восстанавливается'),
    slow: () => tr('Связь с WhatsApp не возвращается уже больше 15 минут. Проверьте, что сервер и телефон в сети'),
    absent: () => tr('Программа моста на этом сервере не стоит. Поставьте её ниже и войдите в номер заново. Сообщения, которые пришли раньше, смотрите в телефоне'),
    why: (state, code) => {
      switch (state) {
        case 'on': return code === ASLEEP ? tr('Телефон с этим номером давно не был в сети. Включите его и откройте на нём WhatsApp, иначе через несколько дней CRM отключится') : null;
        case 'wait': return tr('Связь с WhatsApp пропала и восстанавливается сама. Сообщения ждут и не потеряются');
        case 'out': return tr('Номер вышел: CRM убрали из «Связанных устройств» на телефоне или WhatsApp закрыл доступ. Откройте WhatsApp на телефоне, проверьте, что номер работает, и войдите заново');
        case 'limited': return tr('WhatsApp ограничил этот номер. Посмотрите в приложении на телефоне, надолго ли, и до конца срока не пишите через CRM');
        case 'failed':
          if (code === OUTDATED) return tr('Программа моста устарела, и WhatsApp её больше не принимает. Обновите её на странице «Каналы», а если новой версии там ещё нет, отвечайте пока с телефона');
          if (code === 'wa-stream-replaced') return tr('Этот же вход работает ещё где-то, например во второй копии CRM. Отключите его там и войдите заново');
          return tr('Мост не может соединиться с WhatsApp. Проверьте, что телефон в сети, и войдите заново. Код: {code}', { code: code ?? '-' });
        default: return null;
      }
    },
    busy: (name) => tr('Этот номер уже подключает {name}', { name }),
    already: () => tr('Номер уже подключён'),
    noBridge: () => tr('Программа моста не отвечает. Запустите её на этой странице и покажите код ещё раз'),
    silent: () => ({ why: phrase('Программа моста не ответила. Подождите минуту и покажите код ещё раз') }),
    refused: (code) => ({ why: phrase('WhatsApp не дал войти. Проверьте, что телефон в сети и в «Связанных устройствах» есть место, и покажите код ещё раз. Код причины: {code}', { code: code || '-' }) }),
    other: (old, now) => phrase('В этом подключении раньше был другой номер: он заканчивается на {old}, а вошли с номера на {now}. Войдите с прежнего номера, а этот подключите отдельно', { old: tail(old.own), now: tail(now.own) }),
    moved: (name, how) => phrase('Этот номер уже был здесь под названием «{name}». Его переписка теперь в этом подключении. {who}', { name, who: phrase(WHO[how]) }),
    gap: (from, to) => phrase('Связи не было с {from} до {to}. Сообщения за это время WhatsApp сюда не отдаст: посмотрите их в телефоне', { from, to }),
    left: () => tr('Номер отключён от CRM'),
    unsure: () => tr('CRM не смогла убедиться, что номер вышел. Удалите её сами: в WhatsApp на телефоне, «Связанные устройства»'),
    noChat: () => tr('Этого чата у номера больше нет'),
    noPerson: () => tr('Этого номера нет в WhatsApp'),
    notOpened: NOT_OPENED,
    mute: () => tr('WhatsApp не ответил. CRM попробует ещё раз'),
    only: ONLY,
  },
};
