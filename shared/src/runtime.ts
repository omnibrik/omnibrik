// Ответы движка, которыми пользуются несколько разделов.
import type { CalculatorDef } from './calculator.ts';
import type { FieldDef, RowData } from './fields.ts';
import type { Currency } from './money.ts';
import type { FormField, Guide } from './process.ts';

/** GET /api/processes/:id/live?team=<id|all>: вкладка «Контроль». Только заявки, которые сотруднику можно видеть. */
export interface Live {
  total: number;
  late: number;
  /** Заявки, остановленные ошибкой автоматического шага. */
  failed: number;
  steps: Record<string, LiveStep>;
}
export interface LiveStep {
  count: number;
  late: number;
  /** Среднее время шага за последние 30 дней; null, если данных ещё нет. */
  avgMinutes: number | null;
  items: {
    requestId: string;
    no: number;
    title: string;
    /** Имя исполнителя, «Свободна» или название внешнего участника. */
    person: string;
    teamId: string | null;
    since: string;
    dueAt: string | null;
    late: boolean;
  }[];
}

/** GET /api/tasks: мои задачи и свободные задачи моих ролей. */
export interface TaskCard {
  id: string;
  kind: 'task' | 'approval';
  title: string;
  requestId: string;
  requestNo: number;
  requestTitle: string;
  processId: string;
  processName: string;
  kindId: string;
  teamId: string | null;
  /** null: задачу ещё никто не взял. */
  assigneeId: string | null;
  createdAt: string;
  dueAt: string | null;
  late: boolean;
  /** Исполнитель нажал «Не получается». */
  blocked?: Blocked | null;
}
export interface Blocked {
  at: string;
  note: string;
  /** Просит передать задачу другому. */
  pass: boolean;
}

/** GET /api/drafts: начатое мной и не законченное, свежее сверху. */
export interface DraftCard {
  kind: 'task' | 'start';
  taskId: string | null;
  processId: string;
  /** Строка, с которой запускают процесс. */
  rowId: string | null;
  /** Что делать: задача или название процесса. */
  title: string;
  /** Заявка или строка запуска. */
  about: string;
  at: string;
  filled: number;
  total: number;
  /** Название поля, на котором остановились. */
  last: string | null;
  rowsDone: number;
  rowsTotal: number;
  blocked: Blocked | null;
}
/** GET /api/drafts/one?taskId= или ?processId=&rowId=. Значения лежат так, как их набрали. */
export interface SavedDraft {
  data: RowData;
  comment: string;
  teamId: string | null;
  last: string | null;
  at: string;
  labels: Record<string, string>;
}

/** GET /api/tasks/:id: всё, что нужно на экране задачи. */
export interface TaskDetail extends TaskCard {
  status: 'open' | 'done' | 'rejected' | 'cancelled';
  action: string;
  form: FormField[];
  values: RowData;
  /** Уже заполненные поля заявки, чтобы исполнитель видел контекст. */
  context: { field: FieldDef; value: RowData[string] }[];
  /** Строка, с которой началась заявка. Поля скрыты по правам. */
  row: { id: string; baseId: string; title: string; /** Открыта ли этому человеку сама строка: без этого ссылка на неё ведёт к отказу. */ open?: boolean; fields: FieldDef[]; data: RowData } | null;
  /** Строки, выданные этому исполнителю в этой заявке. */
  issued: {
    baseId: string;
    fields: FieldDef[];
    /** Поля, которые можно менять: PATCH /api/issued/:id { data }. */
    editable: string[];
    /** id: запись о выдаче. Готовую строку отмечают POST /api/issued/:id/done, лишнюю возвращают POST /api/issued/:id/return. */
    /** Секреты и скрытая часть открываются кнопкой: POST /api/issued/:id/reveal { field, copy }. */
    rows: { id: string; rowId: string; no: number; data: RowData; status: 'active' | 'done' | 'returned'; returnAt: string | null }[];
  }[];
  /** Почему строк выдали меньше, чем просил шаг. */
  lacking?: string[];
  /** Может ли сотрудник открыть скрытое в полях самой заявки: POST /api/requests/:id/reveal { field, copy }. */
  reveals?: boolean;
  labels: Record<string, string>;
  /** Шаг «Калькулятор»: форма заполняет его поля. Посчитанное в браузере только показывается, в заявку пишет сервер. */
  calculator?: {
    id: string;
    version: number;
    def: CalculatorDef;
    /** Поле калькулятора → поле формы. */
    fields: Record<string, string>;
    /** Значения полей калькулятора, взятые из заявки. */
    fixed: RowData;
  };
  /** Шаг «ИИ» ждёт проверки. why: почему ответ отдан человеку; drafted: в форме уже стоит то, что предложил ИИ. */
  ai?: { why: string; drafted: boolean };
  /** Комментарий, с которым заявку вернули на этот шаг. */
  returnedWith: string | null;
  /** Обучение. Нет значения: показывать нечего. */
  learning?: TaskLearning;
}
/** «Как это сделать» на странице задачи. */
export interface TaskLearning {
  /** stepId '': общая инструкция процесса. */
  parts: { stepId: string; guide: Guide; /** Прочитал эту редакцию. */ read: boolean; folded: boolean }[];
  /** Обязательную инструкцию ещё не прочитали: форма и строки придут после «Понятно». */
  locked: boolean;
}

/** POST /api/processes/:id/start */
export interface StartBody {
  data: RowData;
  rowId?: string;
  /** Команда заявки. По умолчанию команда того, кто запускает. */
  teamId?: string;
}
export interface StartReply {
  requestId: string;
  no: number;
  /** Первая задача, если она досталась тому, кто запустил. */
  taskId: string | null;
}

/** GET /api/requests/:id */
export interface RequestDetail {
  id: string;
  no: number;
  title: string;
  status: 'active' | 'done' | 'failed' | 'cancelled' | 'error';
  result: string | null;
  error: string | null;
  process: { id: string; name: string; kindId: string; version: number };
  starterId: string | null;
  teamId: string | null;
  createdAt: string;
  finishedAt: string | null;
  fields: FieldDef[];
  data: RowData;
  labels: Record<string, string>;
  /** open: открыта ли этому человеку сама строка. */
  row: { id: string; baseId: string; title: string; open?: boolean } | null;
  parent: { id: string; no: number; title: string } | null;
  children: { id: string; no: number; title: string; status: string }[];
  /** Где заявка сейчас. */
  now: { stepId: string; text: string; person: string | null; taskId: string | null; dueAt: string | null; late: boolean; /** Ссылка для человека без входа в CRM. */ link: string | null; blocked?: Blocked | null; /** Строка, изменения которой ждёт заявка. Нет или null: ждёт не строку или она этому человеку не видна. */ row?: { id: string; baseId: string; title: string } | null }[];
  /** output: что код написал через console.log. Приходит только тем, кто может менять процесс. */
  log: { at: string; userId: string | null; person: string | null; kind: string; text: string; comment: string | null; output?: string[] }[];
  /** Проходы «Для каждой строки», от старых к новым. */
  loops: LoopView[];
  /** Может ли сотрудник открыть скрытое в полях заявки: POST /api/requests/:id/reveal { field, copy }. */
  reveals?: boolean;
  /** stop: остановить обработку строк. */
  can: { cancel: boolean; retry: boolean; reassign: boolean; stop: boolean };
}
export interface LoopView {
  id: number;
  stepId: string;
  name: string;
  baseId: string;
  base: string;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** Строки ещё обрабатываются. */
  running: boolean;
  /** Проход остановил человек или его прервали вместе с заявкой. */
  stopped: boolean;
  /** Первые 50 строк, с которыми не вышло. rowId null: сама строка сотруднику не открыта. */
  errors: { rowId: string | null; title: string; error: string }[];
}
/** POST /api/processes/:id/start-many: каждая строка сама по себе, одна неудачная не отменяет остальные. */
export interface StartManyReply {
  done: { rowId: string; requestId: string; no: number }[];
  failed: { rowId: string; message: string }[];
}

/** GET /api/x/:token и GET /api/start/:token: страница для человека без входа в CRM. */
export interface ExternalPage {
  /** Название процесса или текст задачи. */
  title: string;
  about: string;
  form: FormField[];
  values: RowData;
  /** decide: кроме формы нужны кнопки «Подтвердить» и «Отказать». */
  mode: 'fill' | 'decide' | 'closed';
  /** Скрытые значения для этого человека: POST /api/x/:token/reveal { n, row }. row: строка, если шаг выдал или нашёл их несколько. */
  hidden?: { n: number; name: string; row?: string }[];
  /** Нужны полям типа money и currency: справочника у внешней страницы нет. */
  currencies: Currency[];
  currency: string | null;
  /** Часы компании: по ним назначена запись. */
  zone?: string;
  /** Строки, которые в форме уже стоят, по id: полям с outside. */
  picked?: Record<string, OuterRow>;
}
/** Строка базы, которую автор процесса разрешил показать снаружи. */
export interface OuterRow {
  id: string;
  title: string;
  /** Поля рядом с названием, которые отметил автор: цена, сколько длится. */
  about: { name: string; text: string }[];
}
/** POST …/pick { field, q, data }: строки для поля с outside. more: подошли не все, их ищут по названию. */
export interface OuterRows {
  rows: OuterRow[];
  more: boolean;
  /** Почему список пуст. */
  why?: string;
}