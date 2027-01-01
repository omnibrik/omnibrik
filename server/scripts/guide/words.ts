// Люди, клиенты и тексты выдуманной мастерской на каждом языке гайда. Телефоны из номеров, отданных для примеров, адреса на example.com.
import type { Lang } from '@crm/shared/i18n';

export type Key = 'vera' | 'igor' | 'mark' | 'lina' | 'dan';
export interface Words {
  company: string;
  people: Record<Key, string>;
  jobs: Record<Key, string>;
  teams: { shop: string; rent: string };
  shifts: { day: string; evening: string };
  clients: string[];
  bikes: [name: string, price: number][];
  /** Что сломалось, что сделать, цена. */
  repairs: [broken: string, todo: string, price: number][];
  /** Почему клиент отказался от ремонта. */
  refusals: string[];
  /** Статьи расходов, которых нет в шаблоне: сколько в месяц и что было. */
  costs: [category: string, plan: number, spent: [daysAgo: number, amount: number, comment: string][]][];
  news: { title: string; text: string; pinned?: boolean; must?: boolean }[];
  chat: [who: Key, text: string][];
  /** Разговор под заявкой на ремонт. */
  talk: [who: Key, text: string][];
  knowledge: { section: string; articles: [title: string, text: string][] }[];
  /** Кого добавляют на снимке про нового сотрудника. */
  newcomer: string;
  /** Файл для загрузки: заголовки и строки, среди них повтор и неверная почта. */
  importRows: string[][];
  /** Что ищут в каталоге бизнесов и в каталоге процессов. */
  business: string;
  vacation: string;
  visits: [name: string, inDays: number, hour: number][];
  /** Выпуск, который будто бы вышел: на странице обновлений видно, как выглядит новая версия. */
  release: { about: string; parts: { kind: 'new' | 'changed' | 'todo' | 'fixed'; items: string[] }[] };
}

export const WORDS: Record<Lang, Words> = {
  ru: {
    company: 'Спица',
    people: { vera: 'Вера Соколова', igor: 'Игорь Лавров', mark: 'Марк Зимин', lina: 'Лина Осипова', dan: 'Дан Орлов' },
    jobs: { vera: 'Управляющая', igor: 'Старший механик', mark: 'Механик', lina: 'Администратор зала', dan: 'Прокат и выдача' },
    teams: { shop: 'Мастерская', rent: 'Прокат' },
    shifts: { day: 'День', evening: 'Вечер' },
    clients: ['Анна Белова', 'Павел Крюков', 'Кафе «Маяк»', 'Ольга Вишнева', 'Тимур Галеев', 'Мария Штерн', 'Курьеры «Быстро»', 'Глеб Морозов', 'Ева Лунина', 'Никита Рябов', 'Школа танцев', 'Роман Титов', 'Софья Кац', 'Артём Левин'],
    bikes: [['Городской «Бриз»', 12], ['Городской «Бриз» 2', 12], ['Горный «Скала»', 18], ['Горный «Скала» 2', 18], ['Детский «Чиж»', 8], ['Складной «Том»', 14], ['Грузовой «Мул»', 25], ['Электро «Искра»', 35]],
    repairs: [
      ['Скрипит цепь, скачут передачи', 'Заменить цепь и кассету', 160], ['Пробито заднее колесо', 'Заменить камеру', 35], ['Не держат тормоза', 'Заменить колодки и трос', 70],
      ['Восьмёрка на переднем колесе', 'Выправить колесо, подтянуть спицы', 55], ['Люфт в рулевой колонке', 'Перебрать рулевую, заменить подшипники', 110], ['Стучит каретка', 'Заменить каретку', 145],
      ['Полное обслуживание к сезону', 'Разобрать, почистить, смазать, настроить', 220], ['Не переключается передняя звезда', 'Настроить передний переключатель', 45], ['Лопнула спица', 'Заменить спицу, выправить колесо', 50],
      ['Течёт вилка', 'Заменить сальники, залить масло', 190], ['Погнута педаль', 'Заменить пару педалей', 65], ['Не горит фара', 'Заменить проводку и лампу', 48],
    ],
    refusals: ['Дорого, пока подожду до весны', 'Решил купить новый велосипед'],
    costs: [
      ['Аренда', 450, [[27, 450, 'Помещение за декабрь']]],
      ['Запчасти', 350, [[26, 134, 'Цепи и кассеты, 6 комплектов'], [18, 66, 'Камеры, 24 штуки'], [9, 92, 'Тормозные колодки и тросы']]],
      ['Реклама', 100, [[22, 60, 'Листовки у входа в парк'], [7, 35, 'Объявление в районной газете']]],
      ['Связь и свет', 120, [[15, 74, 'Электричество'], [14, 28, 'Интернет и телефон']]],
    ],
    news: [
      { title: 'Работаем в праздники', text: '31 декабря открыты до 15:00, 1 и 2 января отдыхаем.\n\nС 3 января всё по обычному графику. Свои смены посмотрите в разделе **График смен**.', pinned: true, must: true },
      { title: 'Новые зимние шины', text: 'Пришли шипованные покрышки 26 и 28 дюймов. Предлагайте клиентам, которые ездят круглый год.' },
      { title: 'Лучший мастер ноября: Игорь', text: 'Больше всех закрытых ремонтов и ни одной просрочки. Спасибо!' },
    ],
    chat: [
      ['lina', 'Доброе утро! На сегодня записаны трое, первый в 10:00.'], ['igor', 'Принял. Кассеты на 9 скоростей ещё остались?'], ['mark', 'Две штуки, верхняя полка.'], ['vera', 'Новую партию привезут завтра после обеда.'],
      ['igor', 'Отлично, тогда «Маяку» сделаю сегодня.'], ['lina', '@Игорь Лавров клиент спрашивает, успеем ли до вечера?'], ['igor', 'Да, к 17:00 будет готово.'],
    ],
    talk: [['lina', 'Клиент просит заодно проверить передний тормоз.'], ['igor', 'Проверю. Если менять колодки, выйдет на 30 дороже.'], ['lina', 'Договорились, он согласен.']],
    knowledge: [
      {
        section: 'Мастерская', articles: [
          ['Как принять велосипед', 'Осмотрите велосипед вместе с клиентом: так не будет споров о царапинах.\n\n## Что сделать\n\n1. Найдите клиента в базе или добавьте нового.\n2. Запустите процесс **Ремонт** и запишите жалобу словами клиента.\n3. Повесьте на руль бирку с номером заявки.\n4. Скажите, что ссылка на согласие придёт сразу после осмотра.\n\n> Не называйте цену до осмотра: её скажет мастер.\n\n## Что проверить сразу\n\n| Что | На что смотреть |\n|---|---|\n| Рама | трещины у каретки и рулевой |\n| Колёса | восьмёрка, спицы, покрышки |\n| Тормоза | держат ли оба |\n'],
          ['Сколько стоит обычный ремонт', 'Цены за работу вместе с деталями.\n\n| Работа | Цена |\n|---|---|\n| Заменить камеру | 35 |\n| Настроить передачи | 45 |\n| Выправить колесо | 55 |\n| Полное обслуживание | 220 |\n\nСкидку до 10% даёт приёмщик, больше только управляющая.'],
          ['Если клиент недоволен', 'Выслушайте, извинитесь и предложите бесплатную проверку. Потом напишите управляющей в чат с номером заявки.'],
        ],
      },
      {
        section: 'Прокат', articles: [
          ['Как выдать велосипед', 'Проверьте документ, возьмите залог и покажите, как работает замок.\n\n- Подкачайте колёса.\n- Проверьте тормоза при клиенте.\n- Запишите, когда велосипед вернут.'],
          ['Что делать, если велосипед не вернули', 'Утром в день возврата система напомнит вам сама. Если прошёл ещё день, позвоните клиенту и сообщите управляющей.'],
        ],
      },
    ],
    newcomer: 'Ника Тарасова',
    business: 'ремонт', vacation: 'отпуск',
    importRows: [
      ['Имя', 'Телефон', 'Почта', 'Откуда узнал'], ['Денис Волков', '+1 202 555 0181', 'volkov@example.com', 'Листовка'], ['Анна Белова', '+1 202 555 0100', 'client1@example.com', ''], ['Велоклуб «Ветер»', '+1 202 555 0182', 'veter@example.com', 'Сайт'],
      ['Полина Ким', '+1 202 555 0183', 'polina@example', 'Друзья'], ['Егор Панин', '+1 202 555 0184', 'panin@example.com', 'Сайт'], ['Рита Соль', '+1 202 555 0185', 'rita@example.com', 'Листовка'],
    ],
    release: { about: 'Печать доски и подсказки в конструкторе.', parts: [{ kind: 'new', items: ['Доску можно напечатать на одном листе', 'Подсказка о шаге появляется, когда на него наводят курсор'] }, { kind: 'fixed', items: ['Даты в выгрузке стоят по порядку'] }] },
    visits: [['Денис Волков', 0, 15], ['Полина Ким', 1, 10], ['Рита Соль', 1, 12], ['Егор Панин', 2, 11], ['Велоклуб «Ветер»', 5, 10], ['Лев Гордон', 6, 14], ['Майя Роз', 7, 9], ['Фёдор Лис', 8, 16]],
  },
  en: {
    company: 'Spoke',
    people: { vera: 'Vera Sutton', igor: 'Owen Lane', mark: 'Mark Winter', lina: 'Lena Osborne', dan: 'Dan Orwell' },
    jobs: { vera: 'Shop manager', igor: 'Senior technician', mark: 'Technician', lina: 'Front desk', dan: 'Rentals' },
    teams: { shop: 'Workshop', rent: 'Rentals' },
    shifts: { day: 'Day', evening: 'Evening' },
    clients: ['Anna Bell', 'Paul Crook', 'Lighthouse Café', 'Olive Cherry', 'Tim Gale', 'Mary Stern', 'Swift Couriers', 'Glen Frost', 'Eva Moon', 'Nick Rowan', 'Dance School', 'Roman Teller', 'Sophie Katz', 'Arthur Levin'],
    bikes: [['Breeze city bike', 12], ['Breeze city bike 2', 12], ['Rock mountain bike', 18], ['Rock mountain bike 2', 18], ['Finch kids bike', 8], ['Tom folding bike', 14], ['Mule cargo bike', 25], ['Spark e-bike', 35]],
    repairs: [
      ['Chain squeaks, gears skip', 'Replace the chain and cassette', 160], ['Flat rear tyre', 'Replace the inner tube', 35], ['Brakes do not hold', 'Replace the pads and cable', 70],
      ['Front wheel wobbles', 'True the wheel, tighten the spokes', 55], ['Loose headset', 'Rebuild the headset, new bearings', 110], ['Bottom bracket knocks', 'Replace the bottom bracket', 145],
      ['Full service before the season', 'Strip, clean, grease and tune', 220], ['Front derailleur sticks', 'Adjust the front derailleur', 45], ['Broken spoke', 'Replace the spoke, true the wheel', 50],
      ['Fork leaks oil', 'Replace the seals, refill the oil', 190], ['Bent pedal', 'Replace both pedals', 65], ['Headlight is dead', 'Replace the wiring and bulb', 48],
    ],
    refusals: ['Too expensive, I will wait until spring', 'Decided to buy a new bike'],
    costs: [
      ['Rent', 450, [[27, 450, 'Premises for December']]],
      ['Parts', 350, [[26, 134, 'Chains and cassettes, 6 sets'], [18, 66, 'Inner tubes, 24 pcs'], [9, 92, 'Brake pads and cables']]],
      ['Advertising', 100, [[22, 60, 'Leaflets at the park gate'], [7, 35, 'Local newspaper ad']]],
      ['Power and internet', 120, [[15, 74, 'Electricity'], [14, 28, 'Internet and phone']]],
    ],
    news: [
      { title: 'Holiday opening hours', text: 'We are open until 15:00 on 31 December and closed on 1 and 2 January.\n\nFrom 3 January everything is back to normal. See your shifts under **Shift schedule**.', pinned: true, must: true },
      { title: 'New winter tyres are in', text: 'Studded tyres, 26 and 28 inch. Offer them to clients who ride all year round.' },
      { title: 'Technician of November: Owen', text: 'The most repairs closed and nothing overdue. Thank you!' },
    ],
    chat: [
      ['lina', 'Good morning! Three bookings today, the first one at 10:00.'], ['igor', 'Got it. Any 9-speed cassettes left?'], ['mark', 'Two, on the top shelf.'], ['vera', 'The new batch arrives tomorrow afternoon.'],
      ['igor', 'Great, then I will finish the café bike today.'], ['lina', '@Owen Lane the client asks if it will be ready by the evening?'], ['igor', 'Yes, ready by 17:00.'],
    ],
    talk: [['lina', 'The client also asks to check the front brake.'], ['igor', 'Will do. If the pads need replacing, it is 30 more.'], ['lina', 'Agreed, he is fine with that.']],
    knowledge: [
      {
        section: 'Workshop', articles: [
          ['How to take in a bike', 'Look the bike over together with the client, so there are no arguments about scratches later.\n\n## What to do\n\n1. Find the client in the table or add a new one.\n2. Start the **Repair** process and write the problem down in the client’s own words.\n3. Hang a tag with the request number on the handlebar.\n4. Say that a link to approve the price will come right after the inspection.\n\n> Do not name a price before the inspection: the technician will.\n\n## What to check at once\n\n| Part | Look for |\n|---|---|\n| Frame | cracks near the bottom bracket and headset |\n| Wheels | wobble, spokes, tyres |\n| Brakes | whether both hold |\n'],
          ['What a usual repair costs', 'Prices include parts.\n\n| Work | Price |\n|---|---|\n| Replace an inner tube | 35 |\n| Tune the gears | 45 |\n| True a wheel | 55 |\n| Full service | 220 |\n\nThe front desk may give up to 10% off, anything more is up to the manager.'],
          ['When a client is unhappy', 'Listen, apologise and offer a free check. Then write to the manager in the chat with the request number.'],
        ],
      },
      {
        section: 'Rentals', articles: [
          ['How to hand over a bike', 'Check the ID, take the deposit and show how the lock works.\n\n- Pump up the tyres.\n- Test the brakes with the client.\n- Write down when the bike comes back.'],
          ['When a bike is not returned', 'The system reminds you on the morning of the return day. If one more day passes, call the client and tell the manager.'],
        ],
      },
    ],
    newcomer: 'Nora Tarrant',
    business: 'repair', vacation: 'vacation',
    importRows: [
      ['Name', 'Phone', 'Email', 'Heard from'], ['Dennis Wolf', '+1 202 555 0181', 'wolf@example.com', 'Leaflet'], ['Anna Bell', '+1 202 555 0100', 'client1@example.com', ''], ['Wind Cycling Club', '+1 202 555 0182', 'wind@example.com', 'Website'],
      ['Pauline Kim', '+1 202 555 0183', 'pauline@example', 'Friends'], ['Edgar Payne', '+1 202 555 0184', 'payne@example.com', 'Website'], ['Rita Salt', '+1 202 555 0185', 'rita@example.com', 'Leaflet'],
    ],
    release: { about: 'Board printing and hints in the builder.', parts: [{ kind: 'new', items: ['A board can be printed on one page', 'Hover over a step to see what it does'] }, { kind: 'fixed', items: ['Dates are in order in exported files'] }] },
    visits: [['Dennis Wolf', 0, 15], ['Pauline Kim', 1, 10], ['Rita Salt', 1, 12], ['Edgar Payne', 2, 11], ['Wind Cycling Club', 5, 10], ['Leo Gordon', 6, 14], ['Maya Rose', 7, 9], ['Fred Fox', 8, 16]],
  },
};
