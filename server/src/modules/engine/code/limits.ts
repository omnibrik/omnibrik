// Договор между сервером и рабочим потоком песочницы.
export const LIMITS = {
  /** Время работы кода, мс. */
  time: 1000,
  /** Сколько ещё ждать поток, который не остановился сам, прежде чем убить его. */
  grace: 1000,
  memory: 32 * 1024 * 1024,
  stack: 256 * 1024,
  /** Вход и выход, в байтах JSON. */
  data: 256 * 1024,
  log: 16 * 1024,
  logLine: 2000,
  logLines: 100,
};
/** Одно обращение кода модуля и один ответ, в знаках JSON. */
export const MESSAGE = 2 * 1024 * 1024;
/** Пределы запуска модуля. Код обращается к системе и ждёт ответа, поэтому время самого кода и общее время считаются отдельно. Числа задаёт администратор в правилах модулей. */
export interface ModuleLimits {
  /** Сколько код считает сам, мс. */
  cpu: number;
  /** Сколько длится запуск вместе с ожиданием ответов, мс. */
  wall: number;
  /** Обращений к системе за один запуск, любых. */
  asks: number;
  /** Байт. */
  memory: number;
  /** Сколько потоков может занять один модуль. */
  atOnce: number;
}

export interface Job {
  code: string;
  /** Вход строкой JSON. */
  input: string;
  /** Время и случайность внутри песочницы. */
  now: number;
  seed: number;
  /** Только проверить запись, ничего не выполняя. */
  check?: boolean;
}
/** Код модуля: функция с именем fn из модуля JavaScript, которой доступен объект crm. */
export interface ModuleJob {
  module: true;
  code: string;
  /** null: ничего не вызывать, только назвать экспортированные функции. */
  fn: string | null;
  input: string;
  /** То, что у crm известно сразу: настройки, кто нажал, язык. Строкой JSON. */
  about: string;
  limits: ModuleLimits;
}
export interface Raw {
  json: string | null;
  error: { name: string; message: string; stack: string } | null;
  log: string[];
  ms: number;
}
/** Обращение кода модуля к системе и ответ на него. */
export interface Ask {
  ask: number;
  method: string;
  /** Список аргументов строкой JSON. */
  args: string;
}
export interface Answer {
  answer: number;
  /** { value } или { error: { message, code } } строкой JSON. */
  json: string;
}
/** Код ждёт ответов и сам сейчас не считает. Число: сколько ответов он уже получил. */
export interface Resting {
  resting: number;
}
