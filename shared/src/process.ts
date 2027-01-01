// Описание процесса. Его рисует конструктор, хранит сервер и выполняет движок.
import type { Dyn, FieldDef, Filter, Json, Op } from './fields.ts';
import { live } from './i18n.ts';
import type { ShiftEmpty } from './shifts.ts';
import type { FieldSight, Show } from './sight.ts';

/**
 * Ссылка на значение внутри заявки:
 *   data.<fieldId>          поле заявки, его заполняют при запуске или на шагах
 *   row.<fieldId>           поле строки, с которой началась заявка (или '@no', '@owner', …)
 *   step.<stepId>.<имя>     результат шага: rowId, rowIds, count, decision, status, requestId
 *                           у «Для каждой строки»: внутри <поле базы> текущей строки, после шага @total, @done, @failed, @skipped, @sum
 *                           у «Ждать ответа сервиса»: url (адрес для ответа, есть ещё до самого шага) и answered
 *                           у «Инструмента сервиса»: called (сервис выполнил вызов), у «ИИ»: person (ответ проверил человек)
 *                           у «Отправить письмо»: sent (нет, если получатель отписался от рассылок или письмо не ушло), у «Сообщения клиенту» с веткой «Не вышло» тоже
 *                           у шагов, которые делает сотрудник: @by (кто выполнил) и @at (когда). Шаг проходили несколько раз: последнее выполнение
 *                           у «Ждать» изменения строки со сроком: came (дождались)
 *   req.no, req.starter, req.team, req.created
 *   client.text, client.name, client.channel, client.address, client.phone, client.files: сообщение, с которого началась заявка (старт «Клиент написал»)
 *                           у старта «Пришло письмо» ещё client.subject (тема) и client.box (наш ящик)
 *   me, my.team, today, now
 */
export type Ref = string;

/** Значение настройки шага: постоянное, из заявки или по формуле. */
export type Operand = { value: Json } | { ref: Ref } | { expr: string };

/** Поле формы. Значение попадает в заявку как data.<id>. see: кому его видно, см. sight.ts. */
export type FormField = FieldDef & { default?: Operand; see?: FieldSight };

export type DueUnit = 'min' | 'hour' | 'day' | 'workday';
export interface Due {
  n: number;
  unit: DueUnit;
  /** Только у срока задачи в минутах и часах: считать лишь время смены исполнителя. */
  shift?: boolean;
  /** Для минут и часов: считать лишь рабочие часы компании. Нет значения: срок идёт и ночью, и в выходные. */
  work?: boolean;
}

/** Срок шага: через сколько времени или к дате из поля. Пустая дата: шаг без срока. */
export type StepDue = Due | { ref: Ref };

/** Кто выполняет шаг. */
export type Executor =
  /**
   * team: 'request' команда заявки, 'any' любая, иначе id команды.
   * shift: только те, кто сейчас на смене, и что делать, когда на смене никого нет. Нет значения: на смены шаг не смотрит.
   */
  | { kind: 'role'; roleId: string; team: string; shift?: ShiftEmpty }
  | { kind: 'user'; userId: string }
  | { kind: 'starter' }
  /** Руководитель команды заявки. of: другой команды, поле типа team с ней самой или типа user с её сотрудником. */
  | { kind: 'lead'; of?: Ref }
  /** Сотрудник из поля типа user. Тот, кто выполнил другой шаг, это ссылка step.<id>.@by. otherwise: кому отдать, если там пусто. Нет значения: как у любого шага без исполнителя, решает правило компании. */
  | { kind: 'ref'; ref: Ref; otherwise?: Fallback | null }
  /** Человек без входа в CRM: получает ссылку на форму шага. label: как его называть, например «Покупатель». */
  | { kind: 'external'; label: string };

/** Запасной исполнитель. */
export type Fallback = { kind: 'role'; roleId: string; team: string } | { kind: 'user'; userId: string } | { kind: 'starter' } | { kind: 'lead' };

export interface Branch {
  id: string;
  label: string;
  /** Условие ветки, поля записаны ссылками Ref. null у последней ветки условия: «во всех остальных случаях». */
  rule: Filter | null;
  /**
   * Только у «Условия»: сколько процентов подходящих заявок пустить в эту ветку, от 0 до 100. Можно взять из поля или посчитать.
   * Жребий один на заявку и шаг, поэтому при повторе ветка та же. Доли соседних веток складываются.
   */
  share?: Operand;
  steps: Step[];
}

interface Common {
  id: string;
  /** Своя подпись на схеме вместо автоматической. */
  title?: string;
  /** Обучение: как выполнять шаг. Показывается у шагов, которые делает сотрудник. */
  guide?: Guide;
}

export type GuideBlock =
  | { id: string; kind: 'text'; text: string }
  /** file: id файла, загруженного через POST /api/processes/:id/guide-files. null: ещё не загрузили. */
  | { id: string; kind: 'image'; file: string | null; caption: string }
  | { id: string; kind: 'video'; url: string }
  | { id: string; kind: 'videoFile'; file: string | null; caption: string }
  /** Статья базы знаний. Кому она закрыта, тот не увидит и её названия. */
  | { id: string; kind: 'article'; articleId: string | null };
/** Инструкция процесса или шага. */
export interface Guide {
  show: boolean;
  blocks: GuideBlock[];
  /** Список «проверь себя». */
  checks: string[];
  /** Нужно прочитать перед первой задачей. */
  must: boolean;
  /** Редакция. Автор увеличивает её, когда инструкция изменилась по существу: тогда читают снова. */
  rev: number;
}

export interface TaskStep extends Common {
  kind: 'task';
  who: Executor | null;
  /** В третьем лице: «проверяет оплату». */
  action: string;
  form: FormField[];
  due: StepDue | null;
  /** remind: напомнить; lead: ещё и сообщить руководителю; return: ещё и вернуть выданные строки в базу. */
  late: 'remind' | 'lead' | 'return';
  /** Роли, которым виден ход этого шага. */
  watchers: string[];
  /** Для шага по ссылке: скрытые значения, которые человек снаружи откроет на своей странице кнопкой. Первое открытие отмечается в заявке. */
  reveal?: Ref[];
  /** Что показать исполнителю, кроме полей, которые он заполняет: data.x, row.x, step.<шаг выдачи>.x. Нет значения: всё, что ему открыто. Только сужает правила самих полей. */
  view?: Ref[];
}
export interface ApprovalStep extends Common {
  kind: 'approval';
  who: Executor | null;
  action: string;
  form: FormField[];
  mode: 'one' | 'all' | 'majority';
  due: StepDue | null;
  /** id шага, куда вернуть при отказе. null: закрыть заявку или, если есть ветки, пойти по ветке «Отказ». */
  reject: string | null;
  /** Две ветки: «Подтверждено» и «Отказ». Нет веток: отказ закрывает заявку или возвращает её на шаг reject. */
  branches?: Branch[];
  /** Что после ветки «Отказ». Нет значения или close: заявка закрывается отказом. next: идёт дальше туда же, куда и после согласия. */
  afterReject?: 'close' | 'next';
  watchers: string[];
  /** Что показать исполнителю, см. TaskStep. */
  view?: Ref[];
}
export interface IssueStep extends Common {
  kind: 'issue';
  baseId: string | null;
  /** Какие строки подходят. Поля: id полей базы, значения могут быть { ref }. */
  filter: Filter;
  who: Executor | null;
  perTake: number;
  perDay: number | null;
  repeat: 'scoped' | 'once' | 'free';
  /** Для scoped: в пределах чего не повторять. 'user', 'team', 'process' или любая Ref, например row.<поле «Сервис»>. */
  scope: string[];
  cooldownDays: number | null;
  /** new, old, random или id поля базы для сортировки по нему. */
  order: string;
  orderDesc?: boolean;
  returnHours: number | null;
  short: 'partial' | 'wait';
  /** true: пока строка у одного сотрудника, другим её не выдают даже в другом сервисе. */
  exclusive: boolean;
  /** Поля строки, которые заполняет получатель. Остальные он только видит. */
  editable: string[];
  /** Как получатель видит поля строки. Поля, которого здесь нет, он видит как в самой базе: секрет и закрытую часть открывает кнопкой. */
  see?: { field: string; show: Show }[];
  /** Если заявка вернулась на этот шаг: true забрать прежние строки, которые ещё не обработали и не отдали клиенту, и выдать заново. Иначе прежние остаются, новые добавляются. */
  renew?: boolean;
}
export interface RecordStep extends Common {
  kind: 'record';
  op: 'create' | 'update' | 'find';
  baseId: string | null;
  /** Для update: source (строка запуска), issued (выданные строки), step:<id> (результат шага) или filter. */
  target: string;
  /** Для find и update с target 'filter'. */
  filter: Filter;
  set: RecordValue[];
  /** Для update: две ветки, «Хватило» и «Не хватило». Нет веток: когда не хватает, заявка останавливается с понятным текстом. */
  branches?: Branch[];
  /**
   * Для create и update: кто станет отвечать за строку. Роль: следующий по очереди из неё, тот, кто дольше всех не получал строк этой базы.
   * Нет значения: у новой строки отвечает автор заявки, у прежней ответственный не меняется.
   */
  owner?: Executor | null;
}
export interface RecordValue {
  fieldId: string;
  /**
   * Нет значения: записать. add и sub: прибавить к числу или сумме в строке и отнять от неё. Одновременные заявки считают по очереди.
   * clear: сделать поле пустым, value при этом { value: null }. У новой строки clear не даёт подставить начальное значение поля.
   */
  op?: 'set' | 'add' | 'sub' | 'clear';
  value: Operand;
  /** Меньше чего значение стать не может. Иначе не меняется ни одна строка этого шага. */
  min?: Operand;
}
export interface MoneyStep extends Common {
  kind: 'money';
  op: 'income' | 'expense' | 'accrual';
  categoryId: string | null;
  accountId: string | null;
  amount: Operand | null;
  /** Валюта суммы. Не задана: валюта поля суммы, а для постоянного числа валюта счёта. Если она не совпала со счётом, сумма пересчитается по курсу. */
  currency?: Operand | null;
  /** Каким набором курсов пересчитывать. Не задан: основной. */
  rateSetId?: string | null;
  /** Для accrual: кому начислить. */
  who: Executor | null;
  /** Для дохода и расхода: каким днём провести. Нет значения, день впереди или его месяц уже закрыт: сегодня. */
  day?: Operand | null;
  comment: string;
}
export interface CalcStep extends Common {
  kind: 'calc';
  /** Куда записать результат: новое поле заявки. */
  field: FormField;
  expr: string;
}
export interface HttpStep extends Common {
  kind: 'http';
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** В адресе, заголовках и теле работают подстановки {{ref}}. */
  url: string;
  headers: { name: string; value: string }[];
  body: string;
  /** Имя секрета из настроек. Подставляется как {{secret}} и никогда не попадает в журнал. */
  secret: string | null;
  /** path: путь в JSON-ответе, например data.rate. */
  save: { path: string; field: FormField }[];
  onError: 'stop' | 'continue';
}
/** Инструмент подключённого сервиса (сервер MCP). Какие сервисы подключены и какие их инструменты разрешены, решает администратор в настройках. */
export interface ToolStep extends Common {
  kind: 'tool';
  connectionId: string | null;
  /** Имя инструмента, как его назвал сервис. */
  tool: string;
  /** path: поле инструмента, вложенные через точку. value: одно значение. text: текст с подстановками {{ref}}; в нём же пишут JSON для сложных полей. */
  inputs: ({ path: string; value: Operand } | { path: string; text: string })[];
  /** path: путь в ответе. Ответ простым текстом лежит под именем text. */
  save: { path: string; field: FormField }[];
  /** Сколько секунд ждать ответа. */
  seconds: number;
  onError: 'stop' | 'continue';
}
/** ИИ читает то, что выбрал автор, и заполняет перечисленные поля. Больше он ничего сделать не может. */
export interface AiStep extends Common {
  kind: 'ai';
  /** Задание словами. Подстановки {{ref}} уходят ИИ отдельно от задания, как данные. */
  task: string;
  /** Поля заявки, в том числе файлы, которые увидит ИИ. */
  give: Ref[];
  /** Сколько последних сообщений переписки с клиентом передать. 0: не передавать. */
  talk: number;
  /** Что заполнить. */
  fill: FormField[];
  /** Когда ответ проверяет человек: если ИИ не уверен, всегда или никогда. never: неуверенный ответ останавливает заявку. */
  check: 'unsure' | 'always' | 'never';
  /** Кто проверяет. */
  who: Executor | null;
  due: StepDue | null;
  late: 'remind' | 'lead' | 'return';
  watchers: string[];
  /** Что показать тому, кто проверяет, см. TaskStep. */
  view?: Ref[];
}
export interface ConditionStep extends Common {
  kind: 'condition';
  question: string;
  branches: Branch[];
}
export interface ParallelStep extends Common {
  kind: 'parallel';
  branches: Branch[];
  join: 'all' | 'first';
}
export interface WaitStep extends Common {
  kind: 'wait';
  mode: 'time' | 'date' | 'change';
  /** Для time: сколько ждать. */
  due: Due;
  /** Для date: до какой даты. */
  until: Ref | null;
  /** Для change: что должно стать верным для строки. Поля: id полей базы. */
  filter: Filter;
  /** Для change: из какой базы строка, за которой следит заявка. Нет значения: строка запуска. */
  baseId?: string | null;
  /** Для change, когда указана baseId: source (строка запуска), issued (выданные строки), step:<id> (строка шага «Строка в базе») или ref:<поле «Связь с базой»>. */
  target?: string;
  /** Если таких строк несколько: дождаться всех (так же, если значения нет) или любой. */
  rows?: 'all' | 'any';
  /** Для change: сколько ждать изменения. Нет значения: без срока. Не дождались: заявка идёт дальше, step.<id>.came равно false. */
  within?: Due | null;
  /** Для change вместе с within, две ветки: «Дождались» и «Не дождались». Нет веток: в обоих случаях дальше по порядку. */
  branches?: Branch[];
}
export interface NotifyStep extends Common {
  kind: 'notify';
  who: Executor | null;
  /** Работают подстановки {{ref}}. */
  text: string;
}
/** Сообщение клиенту заявки туда, откуда он писал. Внутренним обсуждением не связано никак. */
export interface MessageStep extends Common {
  kind: 'message';
  /** Кому, если не клиенту самой заявки: поле «Связь с базой» с его строкой, например row.client или step.<id>.rowId. Нет значения: клиенту этой заявки. */
  to?: Ref | null;
  /** Работают подстановки {{ref}}. */
  text: string;
  /**
   * Одобренный сервисом шаблон: первое сообщение в его канале и запас на случай, когда клиент молчит дольше срока ответа и обычный текст уже никто не примет.
   * id из GET /api/inbox/templates/ready. В values работают подстановки {{ref}}, скрытые значения уходят с точками.
   */
  template?: { channel: string; id: string; values: string[] } | null;
  /** Скрытые значения, которые клиент получит целиком. Остальные уйдут с точками. */
  reveal?: Ref[];
  /** Поля типа «Файл», содержимое которых приложить. */
  files: Ref[];
  /** Ждать ответа: он станет полем reply. */
  wait: boolean;
  /** Текст или файл. Ответ другого вида не подходит: шаг ждёт дальше. */
  reply: FormField | null;
  /** Сколько ждать. null: без срока. Не дождались: заявка идёт дальше, step.<id>.replied равно false. */
  due: Due | null;
  /**
   * Две ветки: «Отправлено» и «Не вышло». Во вторую заявка идёт, когда писать некуда, канал не подключён или сообщение не дошло.
   * Нет веток: шаг останавливается с понятным текстом, а о неудаче доставки остаётся запись в истории.
   */
  branches?: Branch[];
}
/** Письмо на любой адрес. Ответ на него находит эту же заявку. */
export interface MailStep extends Common {
  kind: 'mail';
  /** С какого ящика. null: с того, куда писали, иначе с ящика команды заявки, иначе с общего. */
  mailboxId: string | null;
  /** Ровно один получатель: { ref } на поле с почтой или { value: 'info@example.com' }. */
  to: Operand | null;
  /** Работают подстановки {{ref}}. */
  subject: string;
  /** Работают подстановки {{ref}} и форматирование: **жирный**, _курсив_, # заголовок, строки с «- » списком, [текст](https://адрес). */
  text: string;
  /** Скрытые значения, которые получатель увидит целиком. Остальные уйдут с точками. */
  reveal?: Ref[];
  /** Поля типа «Файл», содержимое которых приложить. */
  files: Ref[];
  /** Рассылка: в письме будет ссылка «Отписаться», а отписавшиеся его не получат. Внутри «Для каждой строки» так всегда. */
  bulk?: boolean;
  /** Две ветки: «Отправлено» и «Не вышло», как у сообщения клиенту. Отписавшийся тоже идёт во вторую. */
  branches?: Branch[];
}
/** Документ по шаблону: счёт, акт, договор. Заявка ждёт, пока файл соберётся. */
export interface PaperStep extends Common {
  kind: 'paper';
  paperId: string | null;
  /** О какой строке документ, если шаблон сделан для базы: ссылка на поле «Связь с базой». null: о строке запуска. */
  row: Ref | null;
  format: 'pdf' | 'word' | 'both';
  /** Поле заявки типа «Файл», куда положить готовый документ. null: он будет только в списке документов. */
  field: FormField | null;
  /** Поле типа «Файл» той строки, о которой документ: файл добавится к тем, что там уже лежат. */
  rowField?: string | null;
  /** Если заявка вернулась на этот шаг: true это новый документ со своим номером. Иначе новая версия прежнего с тем же номером. */
  renew?: boolean;
  /** Попросить клиента согласиться с документом по личной ссылке. to: почта или телефон, куда придёт код; null: чат, в котором клиент писал. due: сколько ждать; null: 14 дней. */
  consent?: { to: Operand | null; due: Due | null } | null;
  /** Только вместе с согласием, две ветки: «Согласен» и «Не согласился». */
  branches?: Branch[];
}
export interface SubprocessStep extends Common {
  kind: 'subprocess';
  /** Другой процесс или свой блок. */
  processId: string | null;
  wait: boolean;
  /** Что передать в поля его формы запуска. */
  inputs: { fieldId: string; value: Operand }[];
}
/** Пересчитать сумму в другую валюту и зафиксировать курс на этот момент. */
export interface ConvertStep extends Common {
  kind: 'convert';
  amount: Operand | null;
  /** Из какой валюты, код. null: валюта самого поля суммы. */
  from: Operand | null;
  /** В какую: { value: 'USDT' } или ссылка data.<поле типа currency>. Валюта результата задана в field так же: currency или currencyField. */
  to: Operand | null;
  /** Курс из набора (setId null: основной) или свой, например поле «Курс» из формы: сколько новой валюты стоит единица прежней. */
  rate: { kind: 'set'; setId: string | null } | { kind: 'value'; value: Operand };
  /** Наценка к курсу в процентах, может быть отрицательной. */
  markup: number;
  /** Куда записать сумму (money) и использованный курс (number). */
  field: FormField;
  rateField: FormField | null;
}
/** Системное действие другого модуля: закрыть вход сотруднику, собрать ведомость. Список отдаёт GET /api/actions. */
export interface ActionStep extends Common {
  kind: 'action';
  action: string;
  /** Ключи: id входов действия. */
  inputs: Record<string, Operand>;
}
/** Свой расчёт на JavaScript. Работает в песочнице сервера: без сети, файлов, таймеров и доступа к базе. */
export interface CodeStep extends Common {
  kind: 'code';
  /** Что код получит как input.<name>. */
  inputs: { name: string; value: Operand }[];
  /** Тело функции: получает input, возвращает объект. */
  code: string;
  /** Какие ключи этого объекта в какие поля заявки записать. Остальные отбрасываются. */
  outputs: { key: string; field: FormField }[];
}
/** Сотрудник заполняет калькулятор, посчитанное становится полями заявки. Считает сервер. */
export interface CalculatorStep extends Common {
  kind: 'calculator';
  who: Executor | null;
  action: string;
  calculatorId: string | null;
  /** Версия калькулятора. Её ставит публикация: правка калькулятора не меняет работающий процесс. */
  version?: number;
  /** key: id поля калькулятора. field: его заполняет сотрудник, это поле заявки. value: берётся из заявки, поменять нельзя. */
  inputs: ({ key: string; field: FormField } | { key: string; value: Operand })[];
  /** key: id строки калькулятора. */
  outputs: { key: string; field: FormField }[];
  due: StepDue | null;
  late: 'remind' | 'lead' | 'return';
  watchers: string[];
  /** Что показать исполнителю, см. TaskStep. */
  view?: Ref[];
}
/** Своя цепочка шагов для каждой подходящей строки базы. Строки идут порциями и не мешают друг другу: ошибка на одной не останавливает остальные. */
export interface EachStep extends Common {
  kind: 'each';
  baseId: string | null;
  /** Какие строки взять. Список составляется один раз, когда заявка пришла на шаг. */
  filter: Filter;
  /** new, old или id поля базы. */
  order: string;
  orderDesc?: boolean;
  /** Не больше стольких строк, до 10 000. */
  limit: number;
  /** Что сложить по удачным строкам: поле текущей строки или поле заявки, которое заполнили внутри. */
  sum: Ref | null;
  /** Пересчитывать суммы в разных валютах в основную. setId null: основной набор курсов. Нет значения: разные валюты не складываются. */
  rates?: { setId: string | null } | null;
  /** Ровно одна ветка: что сделать с каждой строкой. */
  branches: Branch[];
}
/** Заявка ждёт, пока другой сервис пришлёт ответ на адрес step.<id>.url. Этот адрес вставляют в «Запрос в сервис», который стоит раньше. */
export interface AnswerStep extends Common {
  kind: 'answer';
  /** Какой ответ подходит, все условия сразу. path: путь в JSON ответа, например data.status. Пусто: подходит любой. */
  accept: { path: string; op: Op; value?: Json | Dyn }[];
  /** Что взять из ответа. */
  save: { path: string; field: FormField }[];
  /** Проверка подписи HMAC тела ответа. secret: имя секрета из настроек, header: заголовок с подписью. */
  sign: { secret: string; header: string; algo: 'sha256' | 'sha512' | 'sha1' } | null;
  /** Сколько ждать. null: без срока. */
  due: Due | null;
  /** Две ветки: «Ответ пришёл» и «Не ответили». */
  branches: Branch[];
}
/** Одно число или значение по строкам базы. */
export interface TotalStep extends Common {
  kind: 'total';
  baseId: string | null;
  filter: Filter;
  op: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'first' | 'last';
  /** Поле базы, по которому считать. Для count не нужно. */
  of: string | null;
  /** Для first и last: по какому полю определить порядок. Нет значения: по дате создания строки. */
  order?: string;
  /** Пересчитывать суммы в разных валютах в валюту результата. setId null: основной набор курсов. Нет значения: разные валюты не складываются. */
  rates?: { setId: string | null } | null;
  /** Куда записать результат: новое поле заявки. */
  field: FormField;
}
export interface GotoStep extends Common {
  kind: 'goto';
  target: string | null;
}
export interface EndStep extends Common {
  kind: 'end';
  label: string;
  outcome: 'ok' | 'fail';
  /** Показать итог тому, кто подал заявку по ссылке, на сайте или боту: «Вы записаны. Ждём вас». Увидит, если заявка закончилась сразу. Нет значения: он видит только «Заявка отправлена». */
  show?: boolean;
}

export type Step =
  | TaskStep | ApprovalStep | IssueStep | RecordStep | MoneyStep | CalcStep | ConvertStep | HttpStep
  | ConditionStep | ParallelStep | WaitStep | NotifyStep | MessageStep | MailStep | PaperStep | SubprocessStep | ActionStep | CodeStep | CalculatorStep
  | EachStep | AnswerStep | TotalStep | ToolStep | AiStep | GotoStep | EndStep;
export type StepKind = Step['kind'];

export type Start =
  /** Кто может нажать кнопку, решают права роли на процесс (ProcessGrant.start). */
  | { kind: 'button' }
  /** filter проверяется по полям базы. Для change заявка стартует, когда условие стало верным. */
  | { kind: 'row'; baseId: string | null; on: 'create' | 'change'; filter: Filter }
  | ScheduleStart
  | DateStart
  /** Любой человек по ссылке: анкета кандидата, заказ покупателя. */
  | { kind: 'link' }
  /** Другой сервис присылает данные на адрес процесса. */
  | HookStart
  /**
   * Клиент написал. channels: [] любые. words: [] любой текст, иначе хотя бы одно из слов.
   * on: first только начало диалога (новый или закрытый), any любое сообщение, пока у клиента нет открытой заявки этого же процесса.
   * Ответ на вопрос другой заявки новую не начинает.
   * baseId: база клиентов. Если клиент уже связан со строкой, она доступна как row.<поле>.
   */
  | { kind: 'client'; channels: string[]; words: string[]; on: 'first' | 'any'; baseId: string | null }
  | MailStart;

/** Один элемент сопоставления: что из сообщения в какое поле положить. Пути описаны в hook.ts: customer.phone, items.*.name, answers.[name=email].value, @headers.x-topic. */
export interface HookTake {
  /** id поля формы. Несколько строк с одним текстовым полем складываются через пробел: имя и фамилия. */
  field: string;
  path: string;
  /** Что взять из списка: first первое, last последнее, join всё через запятую, count сколько их, sum сумму. Нет значения: в текст через запятую, иначе первое. */
  list?: 'first' | 'last' | 'join' | 'count' | 'sum';
  /**
   * minor: сумма пришла в самых мелких единицах, 1099 это 10,99. dmy и mdy: что стоит первым в дате 03/04/2026, день или месяц.
   * point и comma: чем в числе отделена дробь, точкой или запятой. У «1,299» это решает, тысяча там или чуть больше единицы.
   */
  as?: 'minor' | 'dmy' | 'mdy' | 'point' | 'comma';
  /** Только для поля «Связь с базой»: завести строку этой базы на каждый элемент списка path. set: поля базы. key: поле, по которому узнать уже имеющуюся строку и взять её. */
  rows?: { set: { field: string; path: string; list?: HookTake['list']; as?: HookTake['as'] }[]; key?: string };
}
export interface HookRule {
  path: string;
  op: Op;
  value?: Json;
}
/** Как убедиться, что сообщение прислал тот самый сервис. secret: имя секрета из настроек. */
export type HookSign =
  /** Подпись HMAC. over: что подписано, если не одно тело: v0:{time}:{body}. time: заголовок со временем, старше пяти минут не принимается. */
  | { way: 'hmac'; secret: string; header: string; algo: 'sha256' | 'sha512' | 'sha1'; time?: string; over?: string }
  /** В одном заголовке время и подпись: t=1798765432,v1=5257… */
  | { way: 'timed'; secret: string; header: string }
  /** Заголовки webhook-id, webhook-timestamp и webhook-signature: standardwebhooks.com. */
  | { way: 'standard'; secret: string }
  /** Секретное слово без подписи: в заголовке, в адресе после «?» или в самом сообщении. */
  | { way: 'word'; secret: string; in: 'header' | 'query' | 'body'; name: string };
/** Сервис проверяет адрес запросом GET, прежде чем слать сообщения. */
export interface HookCheck {
  /** Какое значение из адреса вернуть в ответ: hub.challenge. null: сервису хватает ответа 200. */
  echo: string | null;
  /** Слово, которое сервис пришлёт вместе с проверкой: в каком значении адреса и имя секрета. */
  word?: { name: string; secret: string } | null;
}
/** Другой сервис присылает данные на адрес процесса. Без take ключи сообщения это id или названия полей формы. */
export interface HookStart {
  kind: 'webhook';
  take?: HookTake[];
  /** Список в сообщении: на каждый его элемент своя заявка. */
  each?: string;
  /** Какие сообщения брать, все условия сразу. */
  accept?: HookRule[];
  /** Путь к номеру сообщения или заказа. Второе сообщение с тем же номером заявку не начнёт. */
  once?: string;
  sign?: HookSign | null;
  check?: HookCheck | null;
}

/**
 * Пришло письмо. Значения письма доступны как client.*. Ответ на письмо другой заявки новую не начинает.
 * Автоответы об отпуске и сообщения о недоставке процесс не запускают никогда.
 */
export interface MailStart {
  kind: 'mail';
  /** Ящик, в который пришло письмо. null: любой. */
  mailboxId: string | null;
  /** Условия по письму: client.subject, client.text, client.address, client.name, client.files, client.box. */
  filter: Filter;
  /** first: только начало переписки, any: любое письмо, пока у отправителя нет открытой заявки этого процесса, each: каждое письмо. */
  on: 'first' | 'any' | 'each';
  /** Брать и письма, которые отправила программа: уведомления магазинов, банков, рассылки. */
  robots: boolean;
  /** База клиентов: если отправитель уже связан со строкой, она доступна как row.<поле>. */
  baseId: string | null;
}

export interface ScheduleStart {
  kind: 'schedule';
  every: 'min' | 'hour' | 'day' | 'week' | 'month';
  /** День недели 1–7 или число месяца 1–28. Для остальных не нужен. */
  day: number;
  /** Во сколько по часам компании. Для min и hour не нужно. */
  time: string;
  /** Для min и hour: раз в сколько минут (от 5) или часов. Отсчёт от полуночи. */
  n?: number;
  /** Дни недели 1–7: по каким дням запускать. Для week заменяет day. */
  days?: number[];
  /** Для month: в последний день месяца вместо числа. */
  last?: boolean;
  /** Только рабочие дни компании. Число месяца, выпавшее на выходной, переносится на следующий рабочий день, последний день месяца на предыдущий. */
  workdays?: boolean;
}
/** По дате в строке базы: один раз для каждой строки и даты. Дату перенесли: сработает снова. */
export interface DateStart {
  kind: 'date';
  baseId: string | null;
  /** Поле типа «Дата» или «Дата и время». */
  field: string;
  /** За сколько до даты или через сколько после неё. n = 0: в саму дату. Минуты и часы только для поля «Дата и время». workday: выходные и праздники компании не считаются. */
  shift: { n: number; unit: 'min' | 'hour' | 'day' | 'workday' | 'week' | 'month'; dir: 'before' | 'after' };
  /** Во сколько по часам компании. null только для поля «Дата и время»: в то же время, что записано в поле. */
  time: string | null;
  /** Каждый год в этот день, например в день рождения. */
  yearly?: boolean;
  /**
   * Момент уже прошёл, а строка появилась или дату поставили только сейчас: начать сразу. Раньше даты: пока сама дата не наступила, в том числе для строк,
   * которые были до публикации. Позже даты: только для строк, которые добавили или изменили после неё. Нет значения: такие строки пропускаются.
   */
  missed?: boolean;
  /** Какие строки подходят. Проверяется в день запуска. */
  filter: Filter;
}

export interface ProcessDef {
  start: Start;
  /** Что заполнить при запуске. */
  form: FormField[];
  /** Название заявки, работают подстановки {{ref}}. */
  title: string;
  steps: Step[];
  /** null: процесс доступен всем командам. */
  teams: string[] | null;
  /** Общая инструкция процесса. */
  guide?: Guide;
}

/** Кто запускает процесс: сотрудник кнопкой, клиент по ссылке или сама система. */
export const STARTED = live({ hand: 'По кнопке', link: 'По ссылке', self: 'Запускаются сами' } as const);
export type Started = keyof typeof STARTED;
export const startedBy = (kind: string): Started => (kind === 'button' ? 'hand' : kind === 'link' ? 'link' : 'self');

export const emptyDef = (): ProcessDef => ({ start: { kind: 'button' }, form: [], title: '', steps: [], teams: null });

/** Описание системного действия для конструктора. */
export interface ActionInfo {
  id: string;
  name: string;
  about: string;
  inputs: FieldDef[];
  /** Вход, в тексте которого можно подставлять значения заявки: {{data.<поле>}}. */
  template?: string;
  /** Что доступно дальше как step.<id>.<имя>. */
  outputs: FieldDef[];
  /** Почему действие сейчас не выполнить: например, его модуль выключен. В новый шаг такое не предлагают. */
  off?: string;
  /** Чего не хватает, чтобы оно сработало, например основной валюты. Процесс опубликовать можно, но заявка не начнётся. */
  wants?: string;
  /** Личные данные этому действию не передают. */
  noPersonal?: boolean;
}

/** Находит подстановки {{ref}} в тексте. */
export const textRefs = (text: string): string[] => [...new Set([...text.matchAll(/\{\{([^{}]+)\}\}/g)].map((m) => m[1].trim()))];
/** Пустое значение уходит вместе со своим знаком и кавычками: «Примерка: , Анна» читается «Примерка: Анна», а «Здравствуйте, !» как «Здравствуйте!». */
export const fillText = (text: string, get: (ref: string) => string): string => {
  const full = text.replace(/\{\{([^{}]+)\}\}/g, (_, ref: string) => get(ref.trim()) || '\0');
  if (!full.includes('\0')) return full;
  return full
    .replace(/«[ \t]*\0[ \t]*»|\([ \t]*\0[ \t]*\)|"[ \t]*\0[ \t]*"/g, '\0')
    .replace(/(^|\n|[,:;·(«][ \t]*)(?:\0[ \t]*[,;·][ \t]*)+/g, '$1')
    .replace(/(?:(?:[ \t]*[,;·]|[ \t]+[–—-])[ \t]*\0)+(?=[ \t\n.!?:;,)»]|$)/g, '')
    .replace(/[ \t]*:[ \t]*\0[ \t]*(?=[.!?]|$)/g, '')
    .replace(/[ \t]*\0(?=[,.:;!?)»\n]|$)/g, '')
    .replace(/(^|[ \t\n])\0[ \t]/g, '$1')
    .replace(/\0/g, '');
};
