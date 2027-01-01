// Правила компании: вопросы, на которые разные компании отвечают по-разному. Вопрос объявляется здесь одной записью, и больше ничего делать
// не нужно: отсюда берутся страница «Правила», документ настройки, доступ ИИ-агента и проверка ответа. В коде: await choiceOf(db, 'payrollSelf').
import type { Habits } from './habits.ts';
import { mark, tr } from './i18n.ts';
import { isPhoneCountry, phoneCountryName } from './phones.ts';
import { count, type Forms } from './plural.ts';
import { can, isAdmin, type Access, type Cap } from './rights.ts';

export const CHOICE_GROUPS = {
  money: mark('Деньги и зарплата'),
  people: mark('Сотрудники'),
  tasks: mark('Процессы и задачи'),
  bases: mark('Базы'),
  clients: mark('Клиенты'),
  talk: mark('Общение в компании'),
  signin: mark('Вход и права'),
  guard: mark('Защита данных'),
  ai: mark('ИИ'),
  modules: mark('Модули'),
  copy: mark('Пробная копия'),
  system: mark('Обновления и резервные копии'),
  wishes: mark('Пожелания сотрудников'),
  menu: mark('Меню'),
  formats: mark('Даты, неделя и бумага'),
};
export type ChoiceGroup = keyof typeof CHOICE_GROUPS;

interface Common {
  group: ChoiceGroup;
  /** Кто решает. admin: только администратор. Право, которое само выигрывает от ответа, сюда не ставят. */
  by: Cap | 'admin';
  /** Вопрос словами, как его задал бы человек. */
  ask: string;
  about?: string;
  /** Чем грозит ответ. Ключ это сам ответ: true, lead, null. У числа ещё порог: «>60», «<3». */
  danger?: Readonly<Record<string, string>>;
  /** Нужно немногим: на странице лежит под «Дополнительно». */
  rare?: true;
  /** Ответ не показывают тем, кто его не меняет: зная порог, его обойдут. */
  quiet?: true;
}
/** Часы, например ночь с 22:00 до 06:00. */
export interface Hours {
  from: string;
  to: string;
}
export type ChoiceDef = Common &
  (
    | { kind: 'yes'; usual: boolean }
    | { kind: 'one'; options: Readonly<Record<string, string>>; usual: string }
    /** none: что значит «без числа». Есть подпись, значит, ответ null разрешён. */
    | { kind: 'number'; usual: number | null; min: number; max: number; unit: readonly [string, string, string]; none?: string }
    | { kind: 'hours'; usual: Hours }
    /** Страна двумя буквами. none: что значит «не выбрана». */
    | { kind: 'country'; usual: null; none: string }
  );

export const CHOICES = {
  payrollSelf: {
    group: 'money', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Может ли тот, кто собрал ведомость, сам её утвердить?'),
    about: mark('Обычно собирает один человек, а утверждает другой. Если зарплатой у вас занимается кто-то один, включите'),
    danger: { true: mark('Один человек сможет и начислить деньги, и утвердить выплату. Ошибку или обман никто не заметит вовремя') },
  },
  bonusSelf: {
    group: 'money', by: 'admin', kind: 'one', usual: 'finance',
    ask: mark('Кто может назначить премию или штраф самому себе?'),
    options: { nobody: mark('Никто, это делает другой человек'), finance: mark('Тот, кто готовит зарплату'), lead: mark('И он, и руководитель команды') },
    danger: { lead: mark('Руководитель сможет назначать премии себе. Они видны в ведомости и в журнале') },
  },
  gradeSelf: {
    group: 'money', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Можно ли менять уровень самому себе и одобрять своё повышение?'),
    about: mark('От уровня зависят ставка и комиссия. Администратору это можно всегда'),
    danger: { true: mark('Тот, кто настраивает мотивацию, сможет поднять ставку себе') },
  },
  payrollReturn: {
    group: 'money', by: 'admin', kind: 'one', usual: 'no',
    ask: mark('Можно ли вернуть утверждённую ведомость, пока деньги не выплачены?'),
    about: mark('Вычтенные авансы и удержания отменятся, а суммы посчитаются заново и по новым курсам. Расчётный лист сотрудники снова увидят, когда ведомость утвердят ещё раз'),
    options: { no: mark('Нет, разницу учитывают в следующем месяце'), approve: mark('Да, её возвращает тот, кто утверждает выплату'), both: mark('Да, и тот, кто готовит зарплату, тоже') },
    danger: { both: mark('Тот, кто готовит зарплату, сможет снять чужое утверждение и поменять суммы. Выплатить их без нового утверждения всё равно нельзя') },
  },
  payMinus: {
    group: 'money', by: 'admin', kind: 'one', usual: 'stop',
    ask: mark('Что делать, если штрафы и отменённые комиссии больше заработка?'),
    options: { stop: mark('Не утверждать ведомость, пока начисления не поправят'), next: mark('Ничего не выплатить, а остаток вычесть из следующей зарплаты'), forgive: mark('Ничего не выплатить, а остаток простить') },
    danger: { next: mark('Во многих странах закон ограничивает, сколько можно вычесть из зарплаты. Сверьтесь с бухгалтером') },
  },
  bonusMonths: {
    group: 'money', by: 'admin', kind: 'one', usual: 'open',
    ask: mark('За какой месяц можно назначить премию или штраф?'),
    options: { open: mark('За любой, пока ведомость того месяца не утверждена'), last: mark('За этот и за прошлый'), now: mark('Только за этот') },
  },
  rateSince: {
    group: 'money', by: 'admin', kind: 'one', usual: 'day',
    ask: mark('Ставку в карточке сотрудника поменяли. С какого дня платить по новой?'),
    about: mark('Точный день можно вписать рядом со ставкой, в поле «Ставка действует с»: тогда считают по нему. Этот ответ нужен, когда поле пустое'),
    options: { day: mark('Со дня, когда её поменяли'), month: mark('С начала того же месяца'), next: mark('Со следующего месяца') },
  },
  commissionMany: {
    group: 'money', by: 'motivation', kind: 'one', usual: 'all',
    ask: mark('Если заявка подходит под несколько правил комиссии, по каким из них платить человеку?'),
    about: mark('Ответ действует на заявки, которые закроются после него'),
    options: { all: mark('По всем сразу'), best: mark('Только по тому, где выходит больше'), first: mark('Только по первому в списке правил') },
  },
  commissionPaid: {
    group: 'money', by: 'admin', kind: 'yes', usual: true,
    ask: mark('Можно ли отменить комиссию, которую уже выплатили?'),
    about: mark('Например, клиент вернул деньги. Сумму вычтет ближайшая ведомость'),
  },
  rateHand: {
    group: 'money', by: 'admin', kind: 'one', usual: 'settings', rare: true,
    ask: mark('Кто может ввести курс руками?'),
    about: mark('Источники обновляют курсы сами при любом ответе, а процесс с действием «Записать курс» работает так, как его собрали'),
    options: { settings: mark('Тот, кто настраивает финансы'), operate: mark('И тот, кто проводит операции'), admin: mark('Только администратор') },
    danger: { operate: mark('Тот, кто проводит операцию, сможет сам поставить курс, по которому её посчитают. Каждое изменение видно в журнале') },
  },
  rateJump: {
    group: 'money', by: 'finance_settings', kind: 'number', usual: 3, min: 2, max: 1000, unit: ['раз', 'раза', 'раз'], none: mark('Не переспрашивать'), rare: true,
    ask: mark('Во сколько раз должен измениться курс, чтобы система переспросила?'),
    about: mark('Такой курс ждёт, пока его подтвердит человек'),
    danger: { null: mark('Опечатка или сбой источника сразу попадёт в расчёты') },
  },
  timeSelf: {
    group: 'people', by: 'admin', kind: 'one', usual: 'up',
    ask: mark('Кто одобряет рабочее время самого руководителя?'),
    options: { up: mark('Тот, кто над ним, а если никого нет, администратор'), self: mark('Он сам') },
    danger: { self: mark('По одобренным часам считают зарплату, и свои часы руководитель одобрит без проверки') },
  },
  timeBack: {
    group: 'people', by: 'settings', kind: 'number', usual: 1, min: 0, max: 12, unit: ['прошлый месяц', 'прошлых месяца', 'прошлых месяцев'],
    ask: mark('За сколько прошлых месяцев можно исправить рабочее время?'),
    about: mark('Этот месяц можно исправить всегда. Если ведомость за тот месяц уже утверждена, новые часы бухгалтер доначислит сам: система ему об этом напомнит'),
  },
  timeErase: {
    group: 'people', by: 'admin', kind: 'one', usual: 'admin', rare: true,
    ask: mark('Кто может стереть накопленные отметки активности?'),
    about: mark('Одобренное время остаётся: за него платят'),
    options: { admin: mark('Только администратор'), settings: mark('И тот, кто меняет настройки системы') },
  },
  freeTaskTell: {
    group: 'tasks', by: 'settings', kind: 'number', usual: 5, min: 1, max: 1000, unit: ['человеку', 'людям', 'людям'], none: mark('Всем, кто может взять'),
    ask: mark('Скольким людям сразу писать о новой свободной задаче или о диалоге, который никто не взял?'),
    about: mark('Если подходящих людей больше, уведомления не будет: задача и так видна у них в «Моих задачах», а диалог во «Входящих»'),
  },
  taskGone: {
    group: 'tasks', by: 'processes', kind: 'one', usual: 'lead',
    ask: mark('Кому передать задачу, если исполнителя и его заместителя нет?'),
    about: mark('Человек уволен, в отпуске или с нужной ролью никого нет. Если нет и того, кого вы выбрали, задачу получит администратор'),
    options: { lead: mark('Руководителю команды'), owner: mark('Ответственному за процесс, а если его нет, руководителю'), admin: mark('Сразу администратору') },
  },
  ownApprove: {
    group: 'tasks', by: 'admin', kind: 'yes', usual: true,
    ask: mark('Может ли человек сам подтвердить заявку, которую создал?'),
    about: mark('Например, руководитель отправил расход и сам же его согласовал. Если нет, решение уходит другому: коллеге с той же ролью, руководителю выше или администратору. Шаг, где автор процесса выбрал «Автор заявки», работает как раньше'),
  },
  phoneRisky: {
    group: 'tasks', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Можно ли решать в Телеграме то, что касается зарплаты, людей и прав?'),
    about: mark('Например, утвердить ведомость или подтвердить приём сотрудника кнопкой в боте'),
    danger: { true: mark('Телеграм не спрашивает пароль CRM. Тот, кто взял чужой разблокированный телефон, сможет утвердить выплату или выдать доступ') },
  },
  phonePersonal: {
    group: 'tasks', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Может ли бот писать сотруднику личные и скрытые поля заявки?'),
    about: mark('Только в процессах, о которых бот пишет подробно, и только поля, которые этот человек и в CRM видит целиком. В группы они не уходят. Пароли и секреты бот не пишет никогда'),
    danger: { true: mark('Телефон, паспорт или оклад останутся на серверах Телеграма и в телефоне сотрудника. Убрать их оттуда нельзя ни после увольнения, ни когда вы сотрёте их в CRM') },
  },
  rowReason: {
    group: 'bases', by: 'bases', kind: 'yes', usual: false,
    ask: mark('Спрашивать ли причину, когда человек удаляет строку?'),
    about: mark('Причину видно в истории строки и в корзине'),
  },
  rowErase: {
    group: 'bases', by: 'admin', kind: 'one', usual: 'nobody',
    ask: mark('Кто может стереть строку из корзины насовсем, не дожидаясь срока?'),
    about: mark('Нужно, если человек просит удалить свои данные. Сам срок хранения корзины задаётся в «Настройках», «Сервер»'),
    options: { nobody: mark('Никто, она сотрётся сама'), admin: mark('Администратор'), bases: mark('Администратор и тот, кто управляет базами') },
    danger: { bases: mark('Стёртую строку можно вернуть только из резервной копии всей системы') },
  },
  rowHistory: {
    group: 'bases', by: 'bases', kind: 'one', usual: 'view',
    ask: mark('Кто видит историю строки: кто и что в ней менял?'),
    options: { view: mark('Все, кто видит эту строку'), edit: mark('Те, кто может её менять'), bases: mark('Те, кто управляет базами или смотрит журнал') },
  },
  baseViews: {
    group: 'bases', by: 'bases', kind: 'one', usual: 'bases',
    ask: mark('Кто создаёт и меняет общие виды базы?'),
    about: mark('Общий вид видят все, кому открыта база. Личные виды каждый создаёт себе сам'),
    options: { bases: mark('Тот, кто управляет базами'), edit: mark('И все, кто меняет строки этой базы'), view: mark('Все, кому эта база открыта') },
  },
  clientWrite: {
    group: 'clients', by: 'settings', kind: 'one', usual: 'works',
    ask: mark('Кто может писать клиенту прямо из заявки?'),
    options: { works: mark('Кто работает с заявкой'), sees: mark('Все, кто видит заявку') },
  },
  inboxContacts: {
    group: 'clients', by: 'admin', kind: 'yes', usual: true,
    ask: mark('Видны ли во «Входящих» телефоны и почта клиентов сотруднику, которому база клиентов закрыта?'),
    about: mark('Если нет, вместо телефона он увидит точки, а у клиента без имени номер диалога. Отвечать клиенту это не мешает'),
  },
  replyEnter: {
    group: 'clients', by: 'settings', kind: 'one', usual: 'ctrl',
    ask: mark('Какой клавишей отправляется ответ клиенту?'),
    about: mark('Так будет у всех, пока они не выберут своё. Каждый меняет это для себя во «Входящих», кнопка «Звук и клавиши»'),
    options: { ctrl: mark('Ctrl + Enter, а Enter начинает новую строку'), enter: mark('Enter, а Shift + Enter начинает новую строку') },
  },
  clientSound: {
    group: 'clients', by: 'settings', kind: 'yes', usual: true,
    ask: mark('Подавать ли звук, когда клиент написал?'),
    about: mark('Звук слышит тот, кто ведёт диалог, а если его никто не взял, те, кому он открыт. Каждый может выключить его у себя'),
  },
  consentDays: {
    group: 'clients', by: 'settings', kind: 'number', usual: 14, min: 1, max: 365, unit: ['день', 'дня', 'дней'],
    ask: mark('Сколько дней действует ссылка, по которой клиент соглашается с документом?'),
    about: mark('Если в процессе у шага указан свой срок, действует он. Уже отправленные ссылки не изменятся'),
  },
  consentCodes: {
    group: 'clients', by: 'settings', kind: 'number', usual: 10, min: 1, max: 100, unit: ['раз', 'раза', 'раз'], rare: true,
    ask: mark('Сколько раз клиент может попросить код по одной ссылке на документ?'),
  },
  mailOff: {
    group: 'clients', by: 'settings', kind: 'one', usual: 'all',
    ask: mark('Человек отписался от рассылки. С каких ящиков ему больше не писать?'),
    about: mark('Речь только о рассылках. Ответы на его письма и сообщения по его заявкам приходят как обычно'),
    options: { all: mark('Ни с одного'), box: mark('Только с того, от которого он отписался') },
    danger: { box: mark('Рассылка с другого ящика придёт человеку, который уже отписался. Он может пожаловаться на спам, и письма компании начнут попадать туда у всех') },
  },
  mailLoop: {
    group: 'clients', by: 'settings', kind: 'number', usual: 10, min: 3, max: 1000, unit: ['письмо', 'письма', 'писем'], none: mark('Не следить за этим'), rare: true,
    ask: mark('После скольких писем за час с одним адресом считать, что с нами переписывается автоответчик?'),
    about: mark('Столько писем пришло и столько же ответов система отправила сама. После этого процессы на письма с этого адреса не запускаются, пока час не пройдёт'),
    danger: { null: mark('Два автоответчика могут отвечать друг другу без остановки') },
  },
  holdHours: {
    group: 'clients', by: 'settings', kind: 'number', usual: 24, min: 1, max: 168, unit: ['час', 'часа', 'часов'], rare: true,
    ask: mark('Сколько сообщение клиенту может ждать отправки, если почта, бот или номер не работает?'),
    about: mark('Пока срок не вышел, система пробует снова. Потом сообщение отмечается как неотправленное, и сотрудник решает, нужно ли оно ещё'),
  },
  clientGone: {
    group: 'clients', by: 'settings', kind: 'yes', usual: false,
    ask: mark('Клиент удалил своё сообщение у себя в мессенджере. Оставить его текст сотрудникам?'),
    about: mark('Если нет, текст и файлы стираются и в CRM, остаётся только отметка. Исчезающие сообщения стираются всегда. Только у номера WhatsApp, подключённого через мост, их можно хранить: кнопка «Изменить» на его карточке'),
    danger: { true: mark('Клиент думает, что сообщение удалено, а сотрудники продолжат его видеть. Во многих странах человек вправе потребовать, чтобы его данные стёрли') },
  },
  coldDays: {
    group: 'clients', by: 'settings', kind: 'number', usual: 30, min: 1, max: 365, unit: ['день', 'дня', 'дней'], rare: true,
    ask: mark('Через сколько дней молчания клиента новое сообщение ему считается первым?'),
    about: mark('Нужно только каналам, которые пишут с обычного аккаунта компании. Писать первыми через них можно с разрешения и не больше предела за сутки: иначе мессенджер заблокирует номер'),
    danger: { '>90': mark('Сообщения людям, которые давно о вас забыли, чаще отмечают как спам, и номер могут заблокировать') },
  },
  bridgeUpdates: {
    group: 'clients', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Обновлять программу моста без человека?'),
    about: mark('Это чужая программа, через которую работают номера, подключённые неофициально. Ставится только версия, которую мы проверили, и только в часы, выбранные для обновлений. Не заработала: вернётся прежняя. Если нет, администраторам придёт уведомление, и обновят они сами'),
    danger: { true: mark('На время обновления, обычно на пару минут, сообщения этих номеров встанут. Отвечаете клиентам и ночью? Выберите часы потише') },
  },
  clientSkin: {
    group: 'clients', by: 'settings', kind: 'yes', usual: true,
    ask: mark('Показывать клиентам страницы в теме компании?'),
    about: mark('Это кабинет клиента, запись по ссылке и ответы по ссылкам из писем. Если нет, клиенты видят их в «Классике». Форма и чат на вашем сайте всегда в «Классике»'),
  },
  botForms: {
    group: 'clients', by: 'telegram', kind: 'number', usual: 20, min: 1, max: 1000, unit: ['заявка', 'заявки', 'заявок'], rare: true,
    ask: mark('Сколько заявок за сутки один человек может оставить через бота?'),
  },
  chatsOpen: {
    group: 'talk', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Может ли администратор читать личные чаты и группы?'),
    about: mark('Если включить, каждый участник увидит в чате строку об этом. Написанное до включения останется закрытым. Каждое чтение попадает в журнал'),
    danger: { true: mark('Люди перестанут писать в чатах то, что не готовы показать руководству. В некоторых странах читать переписку сотрудников без их письменного согласия нельзя') },
  },
  ownMessage: {
    group: 'talk', by: 'settings', kind: 'one', usual: 'always',
    ask: mark('Сколько времени можно менять и удалять своё сообщение?'),
    about: mark('В чатах, обсуждениях заявок, строк и объявлений'),
    options: { always: mark('Всегда'), day: mark('Сутки'), hour: mark('Час'), never: mark('Нельзя, написанное остаётся') },
  },
  otherMessage: {
    group: 'talk', by: 'admin', kind: 'one', usual: 'nobody',
    ask: mark('Кто может удалить чужое сообщение?'),
    about: mark('На его месте останется «Сообщение удалено», а в журнале запись, кто его убрал'),
    options: { nobody: mark('Никто'), admin: mark('Администратор'), owner: mark('Администратор и тот, кто отвечает за место: за процесс, строку, группу или объявление') },
  },
  groupDelete: {
    group: 'talk', by: 'admin', kind: 'one', usual: 'nobody',
    ask: mark('Кто может удалить группу в чатах?'),
    about: mark('Группа пропадёт у всех участников вместе с перепиской и файлами. Вернуть её можно, пока не вышел срок корзины, обычно 30 дней, потом переписка стирается насовсем'),
    options: { nobody: mark('Никто'), owner: mark('Тот, кто ведёт группу, и администратор, если он в ней участвует'), admin: mark('Только администратор, если он участвует в группе') },
    danger: { owner: mark('Один человек сможет убрать переписку всей группы. Участники узнают об этом из уведомления, запись остаётся в журнале') },
  },
  newsLead: {
    group: 'talk', by: 'news', kind: 'one', usual: 'free',
    ask: mark('Может ли руководитель писать объявления своей команде?'),
    options: { free: mark('Да, публикует сам'), check: mark('Да, но публикует тот, кто ведёт объявления'), no: mark('Нет') },
  },
  kbCheck: {
    group: 'talk', by: 'knowledge', kind: 'yes', usual: false,
    ask: mark('Проверять ли статьи базы знаний перед публикацией?'),
    about: mark('Если да, автор отправляет статью на проверку, а публикует её тот, кто управляет базой знаний'),
  },
  freshMinutes: {
    group: 'signin', by: 'admin', kind: 'number', usual: 10, min: 1, max: 480, unit: ['минута', 'минуты', 'минут'],
    ask: mark('Через сколько времени после входа снова спрашивать пароль перед важным действием?'),
    about: mark('Важное это выплаты, права, секреты и удаление насовсем'),
    danger: { '>60': mark('Тот, кто подойдёт к оставленному открытому компьютеру, сможет выплатить деньги и поменять права') },
  },
  peers: {
    group: 'signin', by: 'admin', kind: 'yes', usual: true,
    ask: mark('Могут ли люди с одинаковыми правами менять друг другу роли, пароль и доступ?'),
    about: mark('Если нет, это делает только администратор. Прав шире своих никто не выдаст при любом ответе'),
  },
  teamLeads: {
    group: 'signin', by: 'admin', kind: 'one', usual: 'teams',
    ask: mark('Кто назначает руководителя команды?'),
    about: mark('Руководитель видит заявки, строки и время своей команды. Себя руководителем назначает только администратор'),
    options: { teams: mark('Тот, кто управляет командами'), admin: mark('Только администратор') },
  },
  teamSelf: {
    group: 'signin', by: 'admin', kind: 'one', usual: 'admin',
    ask: mark('Может ли тот, кто ведёт сотрудников, перевести в другую команду самого себя?'),
    about: mark('Вместе с командой открываются её строки, заявки и переписка, если роль показывает человеку всё в его команде'),
    options: { admin: mark('Нет, его переводит администратор'), self: mark('Да, можно и самому') },
    danger: { self: mark('Человек сможет по очереди перейти в каждую команду и прочитать её заявки, клиентов и переписку. Каждый переход виден в журнале') },
  },
  codeMinutes: {
    group: 'signin', by: 'admin', kind: 'number', usual: 5, min: 1, max: 60, unit: ['минута', 'минуты', 'минут'], rare: true,
    ask: mark('Сколько действует присланный код?'),
    about: mark('Код входа, восстановления пароля и согласия клиента с документом'),
    danger: { '>15': mark('Чем дольше действует код, тем больше времени у того, кто его подсмотрел') },
  },
  codeTries: {
    group: 'signin', by: 'admin', kind: 'number', usual: 5, min: 1, max: 10, unit: ['раз', 'раза', 'раз'], rare: true,
    ask: mark('Сколько раз можно ошибиться в присланном коде?'),
    about: mark('Потом код перестаёт действовать, и нужен новый'),
  },
  limitRaise: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'lead', rare: true,
    ask: mark('Кто может поднять сотруднику дневной предел просмотров?'),
    about: mark('Себе его не поднимает никто'),
    options: { lead: mark('Его руководитель или администратор'), admin: mark('Только администратор') },
  },
  importTwins: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'count',
    ask: mark('В загруженном файле есть скрытое значение, которое уже записано в базе. Что увидит тот, кто загружает файл?'),
    about: mark('Например, телефон, закрытый точками. Кому скрытое открыто во всех строках, тот видит номера строк всегда. Каждая сверка файла со скрытым полем записывается в журнал, а больше четырёх больших файлов за час сверить нельзя'),
    options: { count: mark('Только сколько таких строк'), rows: mark('Номера этих строк') },
    danger: { rows: mark('Из файла с тысячами выдуманных номеров человек узнает, какие из них настоящие и у каких клиентов они записаны') },
  },
  pickBlind: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'stop',
    ask: mark('Поле «Связь с базой» предлагает только подходящие строки, а поле, по которому их отбирают, человеку не видно. Что делать?'),
    about: mark('Например, предлагаются только клиенты без долга, а долг этой роли не открыт. По самому списку человек понял бы, у кого долга нет.'),
    options: { stop: mark('Не давать выбирать и объяснить почему'), show: mark('Показывать подходящие строки') },
    danger: { show: mark('По списку человек догадается о значении, которое ему не показывают. Система только ограничит число попыток') },
  },
  agentForeign: {
    group: 'ai', by: 'admin', kind: 'number', usual: 3, min: 1, max: 72, unit: ['час', 'часа', 'часов'],
    ask: mark('Сколько времени агент спрашивает обо всём важном после того, как прочитал письмо или форму клиента?'),
    about: mark('Клиент может написать «удали базу», и агент примет это за вашу просьбу. У агента с полным доступом это можно выключить в его подключении'),
  },
  aiMoney: {
    group: 'ai', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Может ли процесс сам записать доход или расход после ответа ИИ?'),
    about: mark('Например, ИИ прочитал чек, и расход записался без подтверждения. Начисления сотрудникам, выплаты, людей и права после ответа ИИ всегда подтверждает сотрудник'),
    danger: { true: mark('ИИ ошибётся в сумме или поверит тексту из чужого письма, и неверная запись попадёт в учёт. Для больших сумм поставьте в процессе «Подтверждение»') },
  },
  agentWaiting: {
    group: 'ai', by: 'agents', kind: 'number', usual: 20, min: 1, max: 200, unit: ['просьба', 'просьбы', 'просьб'], rare: true,
    ask: mark('Сколько просьб одного агента может ждать вашего ответа?'),
    about: mark('Когда их больше, агент ждёт, пока вы ответите на прежние'),
  },
  sightPersonal: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'both',
    ask: mark('Личное поле в заявке: что важнее, правило процесса или право роли?'),
    about: mark('Кому видно каждое поле, автор процесса выбирает на вкладке «Кто что видит». А право роли «Видеть личные данные» открывает личное по всей системе'),
    options: { both: mark('Нужно и то и другое'), process: mark('Правило процесса сильнее права роли') },
    danger: { process: mark('Автор процесса, которому открыты личные данные, сможет показать их любому участнику, даже если роль этого человека их не видит') },
  },
  sightOpenWho: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'works',
    ask: mark('Кто открывает закрытое в заявке, если в процессе не сказано иначе?'),
    options: { doers: mark('Только те, кто выполняет в ней шаги'), works: mark('Кто выполняет шаги и кто запустил заявку'), lead: mark('И ещё руководитель команды'), admin: mark('Только администратор') },
    danger: { lead: mark('Руководитель сможет открыть пароли и реквизиты в любой заявке своей команды. Каждое открытие видно в журнале') },
  },
  sightOpenHow: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'usual',
    ask: mark('Как открывают закрытое в заявке, если в процессе не сказано иначе?'),
    about: mark('Каждое открытие записывается в журнал при любом ответе'),
    options: { usual: mark('Пароли и коды после подтверждения входа, остальное просто кнопкой'), login: mark('Всё после подтверждения входа'), button: mark('Всё просто кнопкой') },
    danger: { button: mark('Пароль откроет любой, кто сядет за чужой незаблокированный компьютер') },
  },
  sightFree: {
    group: 'guard', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Показывать закрытые поля тому, кто смотрит свободную задачу и ещё не взял её?'),
    about: mark('Касается полей, у которых в процессе выбрано, кому они видны. Взявший задачу увидит их сразу'),
    danger: { true: mark('Значение увидит каждый, кто мог бы взять задачу, а не один исполнитель') },
  },
  sightOld: {
    group: 'guard', by: 'admin', kind: 'yes', usual: true,
    ask: mark('Если в новой версии процесса поле закрыли, закрывать ли его и в прежних заявках?'),
    about: mark('Открыть поле шире в уже созданных заявках новая версия не может никогда'),
    danger: { false: mark('В прежних заявках значение останется видно тем же людям, что и раньше') },
  },
  alertsTo: {
    group: 'guard', by: 'admin', kind: 'one', usual: 'both', quiet: true,
    ask: mark('Кому сообщать, если сотрудник открывает необычно много?'),
    options: { both: mark('Тем, кому открыт журнал, и руководителю этого сотрудника'), audit: mark('Только тем, кому открыт журнал'), lead: mark('Только руководителю'), none: mark('Никому, только показывать на странице «Кто что открывал»') },
    danger: { none: mark('Если базу начнут выносить, об этом никто не узнает сразу') },
  },
  alertTimes: {
    group: 'guard', by: 'admin', kind: 'number', usual: 4, min: 2, max: 50, unit: ['раз', 'раза', 'раз'], none: mark('Не следить за этим'), quiet: true,
    ask: mark('Во сколько раз больше обычного нужно открыть за день, чтобы это было необычно?'),
    about: mark('Сравнивается с обычным днём этого же сотрудника'),
  },
  alertStrangers: {
    group: 'guard', by: 'admin', kind: 'number', usual: 10, min: 2, max: 1000, unit: ['строка', 'строки', 'строк'], none: mark('Не следить за этим'), quiet: true,
    ask: mark('Сколько чужих строк со скрытыми значениями открыть за десять минут, чтобы это было необычно?'),
  },
  alertNight: {
    group: 'guard', by: 'admin', kind: 'number', usual: 50, min: 1, max: 100_000, unit: ['строка', 'строки', 'строк'], none: mark('Не следить за этим'), quiet: true,
    ask: mark('С какого числа строк выгрузка ночью считается необычной?'),
  },
  alertNightHours: {
    group: 'guard', by: 'admin', kind: 'hours', usual: { from: '22:00', to: '06:00' }, quiet: true,
    ask: mark('Какие часы считать ночью?'),
    about: mark('По часам компании. Если у вас работают круглосуточно, выберите время, когда выгружать точно некому'),
  },
  moduleAuthors: {
    group: 'modules', by: 'admin', kind: 'one', usual: 'any',
    ask: mark('Чьи модули можно ставить?'),
    about: mark('Уже поставленные продолжают работать'),
    options: { any: mark('Любые, а о файле без подписи предупредить'), signed: mark('Только подписанные автором'), known: mark('Только от авторов из списка доверенных') },
  },
  moduleKeepOk: {
    group: 'modules', by: 'settings', kind: 'number', usual: 1, min: 1, max: 365, unit: ['день', 'дня', 'дней'],
    ask: mark('Сколько хранить записи об удачной работе модулей?'),
  },
  moduleKeepLog: {
    group: 'modules', by: 'settings', kind: 'number', usual: 14, min: 1, max: 365, unit: ['день', 'дня', 'дней'],
    ask: mark('Сколько хранить ошибки модулей и записи, которые оставил автор?'),
  },
  copyApply: {
    group: 'copy', by: 'admin', kind: 'one', usual: 'all',
    ask: mark('Кто переносит изменения из пробной копии в рабочую систему?'),
    options: { all: mark('Все, кому открыта пробная копия'), admin: mark('Только администратор') },
  },
  copyDays: {
    group: 'copy', by: 'admin', kind: 'number', usual: null, min: 1, max: 365, unit: ['день', 'дня', 'дней'], none: mark('Хранить, пока её не удалят'),
    ask: mark('Сколько хранить пробную копию, в которую никто не заходит?'),
    danger: { '>0': mark('То, что поменяли в копии и не перенесли, исчезнет вместе с ней') },
  },
  updateAuto: {
    group: 'system', by: 'admin', kind: 'yes', usual: false,
    ask: mark('Ставить исправления без человека?'),
    about: mark('Только версии, где поменялось третье число: 1.4.2 → 1.4.3. Копия, репетиция и возврат назад при ошибке те же. Новые функции всегда ставит человек'),
    danger: { true: mark('Ночью система закроется на несколько минут, и утром все будут работать уже в новой версии') },
  },
  updateHours: {
    group: 'system', by: 'settings', kind: 'hours', usual: { from: '02:00', to: '05:00' },
    ask: mark('В какие часы можно обновляться самой?'),
    about: mark('По времени компании. На эти же часы ставится обновление, которое назначили на ночь'),
  },
  updateLook: {
    group: 'system', by: 'settings', kind: 'one', usual: 'day',
    ask: mark('Как часто узнавать о новых версиях?'),
    about: mark('Где спрашивать, выбирают ниже на этой же странице, обычно это GitHub. Вместе с вопросом о компании ничего не отправляется'),
    options: { day: mark('Раз в день'), week: mark('Раз в неделю'), never: mark('Только когда нажмут «Проверить»') },
  },
  updateTell: {
    group: 'system', by: 'settings', kind: 'one', usual: 'admin',
    ask: mark('Кому сообщать о новых версиях, обновлениях и пожеланиях?'),
    options: { admin: mark('Администраторам'), settings: mark('Всем, кто меняет настройки системы') },
  },
  updateBack: {
    group: 'system', by: 'admin', kind: 'number', usual: 30, min: 1, max: 365, unit: ['день', 'дня', 'дней'], rare: true,
    ask: mark('Сколько хранить прежнюю версию, чтобы можно было вернуться?'),
    about: mark('Вместе с ней хранится копия, сделанная в миг обновления. Самая последняя прежняя версия остаётся, даже если срок вышел'),
  },
  backupHours: {
    group: 'system', by: 'settings', kind: 'hours', usual: { from: '03:00', to: '06:00' },
    ask: mark('Когда делать ежедневную копию?'),
    about: mark('По времени компании. Система при этом работает как обычно'),
  },
  backupDays: {
    group: 'system', by: 'admin', kind: 'number', usual: 14, min: 3, max: 365, unit: ['день', 'дня', 'дней'],
    ask: mark('Сколько дней хранить ежедневные копии?'),
    danger: { '<7': mark('Ошибку, которую заметят через неделю, исправить копией уже не получится') },
  },
  backupMonths: {
    group: 'system', by: 'admin', kind: 'number', usual: 6, min: 1, max: 120, unit: ['месяц', 'месяца', 'месяцев'], none: mark('Только ежедневные копии'),
    ask: mark('Сколько хранить копию за первое число каждого месяца?'),
  },
  backupTry: {
    group: 'system', by: 'admin', kind: 'one', usual: 'each',
    ask: mark('Проверять копию, восстанавливая её отдельно?'),
    about: mark('Система восстановит копию во временную базу и сверит число строк, заявок и операций'),
    options: { each: mark('Каждую'), week: mark('Раз в неделю'), never: mark('Не проверять') },
    danger: { never: mark('О том, что копия испорчена, вы узнаете в тот день, когда она понадобится') },
  },
  restoreWho: {
    group: 'system', by: 'admin', kind: 'one', usual: 'admin',
    ask: mark('Кто может восстановить систему из резервной копии?'),
    about: mark('И вернуть прежнюю версию, потому что вместе с ней возвращаются данные того дня. Делать копии и обновлять систему может каждый, у кого есть право «Настройки»'),
    options: { admin: mark('Только администратор'), settings: mark('Все, у кого есть право «Настройки»') },
    danger: { settings: mark('Из копии возвращаются прежние роли, пароли и суммы. Тот, у кого забрали доступ или деньги, сможет вернуть их себе, а работа всей компании после этого дня пропадёт из системы') },
  },
  wishWho: {
    group: 'wishes', by: 'settings', kind: 'one', usual: 'all',
    ask: mark('Кто может предложить улучшение или сообщить об ошибке?'),
    about: mark('Кнопка в меню профиля. Написанное видят только те, кто меняет настройки, наружу ничего не уходит'),
    options: { all: mark('Все сотрудники'), lead: mark('Руководители команд и те, кто меняет настройки'), nobody: mark('Никто, кнопки нет') },
  },
  phoneCountry: {
    group: 'clients', by: 'settings', kind: 'country', usual: null, none: mark('Не выбрана, такие номера остаются как написаны'),
    ask: mark('Какую страну подразумевает номер телефона без плюса?'),
    about: mark('Номер с плюсом и кодом страны узнаётся всегда. Если клиенты и сотрудники пишут местные номера, выберите страну: тогда местная и международная запись считаются одним номером при звонке, входе в кабинет и поиске похожих строк'),
  },
  menuEmpty: {
    group: 'menu', by: 'sections', kind: 'yes', usual: false,
    ask: mark('Показывать всем разделы, в которых ещё ничего нет?'),
    about: mark('«График смен» без единой смены, «База знаний» без разделов, «Мотивация» без уровней и комиссий. Тот, кто может их начать, видит их всегда. Остальные увидят, как только там что-то появится'),
  },
  weekStart: {
    group: 'formats', by: 'settings', kind: 'one', usual: 'monday',
    ask: mark('С какого дня начинается неделя?'),
    about: mark('От него считаются календари, график смен, отчёты по неделям и слова «на этой неделе»'),
    options: { monday: mark('С понедельника'), sunday: mark('С воскресенья'), saturday: mark('С субботы') },
  },
  dateLook: {
    group: 'formats', by: 'settings', kind: 'one', usual: 'gb',
    ask: mark('Как писать даты на английском?'),
    about: mark('По-русски дата всегда 31.12.2026. По этому же ответу система читает даты с косой чертой в загруженных файлах'),
    options: { gb: '31/12/2026, 18:30', us: '12/31/2026, 6:30 PM', iso: '2026-12-31, 18:30' },
  },
  paperSize: {
    group: 'formats', by: 'settings', kind: 'one', usual: 'A4',
    ask: mark('На какой бумаге печатают документы?'),
    about: mark('Для расчётного листка и новых шаблонов. В готовом шаблоне размер меняют в нём самом'),
    options: { A4: mark('A4, как почти везде'), Letter: mark('Letter, как в США и Канаде') },
  },
} as const satisfies Record<string, ChoiceDef>;

type Value<D> = D extends { kind: 'yes' }
  ? boolean
  : D extends { kind: 'one'; options: infer O }
    ? Extract<keyof O, string>
    : D extends { kind: 'number' }
      ? D extends { none: string }
        ? number | null
        : number
      : D extends { kind: 'country' }
        ? string | null
        : Hours;
export type ChoiceId = keyof typeof CHOICES;
export type Choices = { [K in ChoiceId]: Value<(typeof CHOICES)[K]> };
/** GET /api/choices. Ответы, которые этому человеку показывать не нужно, не приходят. */
export interface ChoicesReply {
  values: Partial<Choices>;
  /** Что он может менять. */
  may: ChoiceId[];
}

export const CHOICE_IDS = Object.keys(CHOICES) as ChoiceId[];
export const choiceDef = (id: ChoiceId): ChoiceDef => CHOICES[id];
export const mayChoose = (a: Access, id: ChoiceId): boolean => {
  const { by } = choiceDef(id);
  return by === 'admin' ? isAdmin(a) : can(a, by);
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Почему такой ответ не подходит. null: подходит. */
export function wrongChoice(id: ChoiceId, v: unknown): string | null {
  const d = choiceDef(id);
  if (d.kind === 'yes') return typeof v === 'boolean' ? null : tr('Ответьте: да или нет');
  if (d.kind === 'one') return typeof v === 'string' && Object.hasOwn(d.options, v) ? null : tr('Выберите один из ответов');
  if (d.kind === 'number') {
    if (v === null) return d.none ? null : tr('Напишите число');
    return Number.isInteger(v) && (v as number) >= d.min && (v as number) <= d.max ? null : tr('Нужно целое число от {min} до {max}', { min: d.min, max: d.max });
  }
  if (d.kind === 'country') return v === null || isPhoneCountry(v) ? null : tr('Нужен код страны из двух букв, например GB, или ничего');
  const h = v as Partial<Hours> | null;
  const clock = (x: unknown) => typeof x === 'string' && CLOCK.test(x);
  if (!h || typeof h !== 'object' || !clock(h.from) || !clock(h.to)) return tr('Укажите время, например 22:00');
  return h.from === h.to ? tr('Начало и конец совпадают') : null;
}
export const sameChoice = (a: unknown, b: unknown): boolean =>
  a === b || (!!a && !!b && typeof a === 'object' && typeof b === 'object' && (a as Hours).from === (b as Hours).from && (a as Hours).to === (b as Hours).to);

/** Сохранённое вместе с обычными ответами. Ответ, который больше не подходит вопросу, заменяется обычным. */
export function choicesOf(saved: Record<string, unknown> | null | undefined): Choices {
  return Object.fromEntries(CHOICE_IDS.map((id) => [id, saved && Object.hasOwn(saved, id) && wrongChoice(id, saved[id]) === null ? saved[id] : choiceDef(id).usual])) as Choices;
}
/** Ответ словами: для страницы, сравнения и журнала. */
export const habitsOf = (c: Choices): Habits => ({ week: c.weekStart, dates: c.dateLook, paper: c.paperSize });
export function tellChoice(id: ChoiceId, v: unknown): string {
  const d = choiceDef(id);
  if (d.kind === 'yes') return v ? tr('да') : tr('нет');
  if (d.kind === 'one') return tr(d.options[String(v)] ?? '');
  if (d.kind === 'number') return v === null ? tr(d.none ?? '') : count(v as number, [...d.unit] as Forms);
  if (d.kind === 'country') return v === null ? tr(d.none) : phoneCountryName(v as string);
  return tr('с {from} до {to}', { from: (v as Hours).from, to: (v as Hours).to });
}
export const dangerOf = (id: ChoiceId, v: unknown): string | null => {
  const { danger } = choiceDef(id);
  if (!danger || (typeof v === 'object' && v !== null)) return null;
  const past = (key: string) => typeof v === 'number' && ((key[0] === '>' && v > Number(key.slice(1))) || (key[0] === '<' && v < Number(key.slice(1))));
  const text = danger[String(v)] ?? Object.entries(danger).find(([key]) => past(key))?.[1];
  return text ? tr(text) : null;
};
