// Мессенджеры на странице «Каналы»: какими способами каждый можно подключить и чем они отличаются. Новый способ это запись здесь и канал с таким же id в registerChannel.
// Пока канала нет, способ показан как ещё не готовый. Каждое утверждение о сервисе взято из его документации, ссылки в docs/ru/admin/channels.md.
import { mark } from './i18n.ts';

export interface Way {
  id: string;
  name: string;
  /** Разрешён самим сервисом. */
  official: boolean;
  /** id канала. null: такого канала в CRM нет и пока не будет. */
  channel: string | null;
  lines: string[];
}
export interface Messenger {
  id: string;
  name: string;
  icon: string;
  ways: Way[];
}
const alone = mark('Только личные ответы: рассылок здесь нет ни у кого.');

export const MESSENGERS: Messenger[] = [
  {
    id: 'whatsapp', name: mark('WhatsApp'), icon: 'message-circle',
    ways: [
      {
        id: 'official', name: mark('Официально, через Meta'), official: true, channel: 'whatsapp',
        lines: [
          mark('Разрешено WhatsApp. Номер подключают у самой Meta, без посредников.'),
          mark('Платно. Первые 1000 ответов за месяц с каждого номера бесплатны, за остальные ответы и за шаблоны Meta берёт деньги.'),
          mark('Обычным текстом отвечают 24 часа после сообщения клиента. Позже и первыми пишут одобренным шаблоном.'),
          mark('В приложении на телефоне этот номер работать перестаёт. Оставить его и там, и здесь может только партнёр Meta, а CRM им пока не является.'),
        ],
      },
      { id: 'bridge', name: mark('С обычного номера, через мост'), official: false, channel: 'whatsapp_bridge', lines: [mark('Номер работает и на телефоне, и в CRM. Платить Meta не нужно, срока ответа нет.'), mark('WhatsApp этого не разрешает: номер могут заблокировать навсегда, и вернуть его мы не сможем.'), alone] },
    ],
  },
  {
    id: 'telegram', name: mark('Телеграм'), icon: 'send',
    ways: [
      {
        id: 'account', name: mark('С обычного аккаунта, официально'), official: true, channel: 'telegram_business',
        lines: [
          mark('Клиенты пишут обычному аккаунту компании, а сотрудники отвечают от его имени из CRM. Телефон работает как раньше.'),
          mark('Разрешено Телеграмом. Premium не нужен, нужен свой бот: он только передаёт сообщения.'),
          mark('Отвечают 24 часа после сообщения клиента. Позже и первыми можно написать с телефона.'),
        ],
      },
      { id: 'bot', name: mark('Через бота'), official: true, channel: 'telegram', lines: [mark('Клиенты пишут боту, а не человеку. Бот показывает меню и принимает заявки по формам.'), mark('Срока ответа нет.'), mark('Первыми писать нельзя: клиент сам открывает бота.')] },
      { id: 'bridge', name: mark('С обычного аккаунта, через мост'), official: false, channel: 'telegram_bridge', lines: [mark('Для тех, кто пишет первым или отвечает позже суток.'), mark('Телеграм может показывать собеседникам, что аккаунт работает в неофициальной программе, и ограничить его.'), alone] },
    ],
  },
  {
    id: 'instagram', name: mark('Instagram'), icon: 'camera',
    ways: [
      {
        id: 'official', name: mark('Официально, через Meta'), official: true, channel: 'instagram',
        lines: [
          mark('Разрешено Instagram. Нужны профессиональный аккаунт и своё приложение Meta.'),
          mark('Отвечают 24 часа после сообщения клиента. Первыми писать нельзя.'),
          mark('Пока Meta не проверила приложение, сообщения могут приходить только от людей, которых вы в него добавили.'),
        ],
      },
      { id: 'bridge', name: mark('С обычного аккаунта, через мост'), official: false, channel: 'instagram_bridge', lines: [mark('Для тех, кому не подошло приложение Meta.'), mark('Понадобятся данные входа. Instagram этого не разрешает и может ограничить аккаунт.'), alone] },
    ],
  },
  {
    id: 'x', name: mark('X (Твиттер)'), icon: 'megaphone',
    ways: [
      { id: 'official', name: mark('Официально'), official: true, channel: null, lines: [mark('Официального подключения к личным сообщениям X в CRM пока нет.')] },
      { id: 'bridge', name: mark('С обычного аккаунта, через мост'), official: false, channel: 'x_bridge', lines: [mark('Личные сообщения обычного аккаунта. X этого не разрешает и может ограничить аккаунт.'), alone] },
    ],
  },
  { id: 'mail', name: mark('Почта'), icon: 'mail', ways: [{ id: 'mail', name: mark('Ящики компании'), official: true, channel: 'mail', lines: [mark('Письма клиентов приходят во «Входящие», ответ уходит с того же ящика. Срока ответа нет, писать первыми можно.')] }] },
  {
    id: 'site', name: mark('Сайт'), icon: 'globe',
    ways: [
      { id: 'site', name: mark('Чат на сайте'), official: true, channel: 'site', lines: [mark('Окно чата и форма заявки на страницах вашего сайта.')] },
      { id: 'portal', name: mark('Кабинет клиента'), official: true, channel: 'portal', lines: [mark('Клиент входит по коду, видит свои заявки и пишет в них.')] },
    ],
  },
];
