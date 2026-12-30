// Какие бывают шаги и с каких настроек каждый начинается. По этому каталогу собираются палитра конструктора и руководство для ИИ-агента.
import { inEvery, live, tr } from './i18n.ts';
import { everything, type FieldDef } from './fields.ts';
import type { Branch, FormField, Step, StepKind } from './process.ts';

export interface KindInfo {
  kind: StepKind;
  name: string;
  hint: string;
  /** Как ещё называют этот шаг: только для поиска. Ищут словами любого языка. */
  words: string;
}
export const KIND_GROUPS: { name: string; kinds: KindInfo[] }[] = live([
  {
    name: 'Люди',
    kinds: [
      { kind: 'task', name: 'Задача', hint: 'Сотрудник что-то делает и заполняет форму', words: 'поручение работа исполнитель форма анкета' },
      { kind: 'approval', name: 'Подтверждение', hint: 'Одобрить, отказать или вернуть', words: 'согласование согласовать утвердить решение проверка' },
      { kind: 'calculator', name: 'Калькулятор', hint: 'Сотрудник заполняет калькулятор, результат попадает в заявку', words: 'посчитать цена смета' },
    ],
  },
  {
    name: 'Данные и деньги',
    kinds: [
      { kind: 'issue', name: 'Выдать строки', hint: 'Раздать строки из базы по правилам', words: 'выдача аккаунт карта ключ товар склад остаток' },
      { kind: 'record', name: 'Строка в базе', hint: 'Создать, найти или изменить строку', words: 'клиент сохранить добавить обновить найти запись' },
      { kind: 'calc', name: 'Расчёт', hint: 'Посчитать значение по формуле', words: 'формула процент сложить умножить' },
      { kind: 'total', name: 'Посчитать по базе', hint: 'Сколько строк, их сумма, среднее, последнее значение', words: 'сумма количество итог остаток' },
      { kind: 'code', name: 'Код', hint: 'Свой расчёт на JavaScript, когда формулы не хватает', words: 'javascript js скрипт программа' },
      { kind: 'ai', name: 'ИИ', hint: 'Прочитать письмо или документ, заполнить поля, подготовить ответ', words: 'нейросеть claude распознать текст' },
      { kind: 'convert', name: 'Конвертация', hint: 'Пересчитать сумму в другую валюту и запомнить курс', words: 'валюта курс обмен доллар евро' },
      { kind: 'money', name: 'Операция', hint: 'Записать доход, расход или начисление', words: 'деньги оплата доход расход платёж начислить премия комиссия' },
      { kind: 'paper', name: 'Создать документ', hint: 'Счёт, акт, договор или этикетка по шаблону, в PDF и Word', words: 'pdf word счёт акт договор печать накладная' },
    ],
  },
  {
    name: 'Логика',
    kinds: [
      { kind: 'condition', name: 'Условие', hint: 'Пойти по разным веткам', words: 'если иначе ветка развилка выбор правило' },
      { kind: 'each', name: 'Для каждой строки', hint: 'Сделать одно и то же с каждой подходящей строкой базы', words: 'цикл повторить список все строки' },
      { kind: 'parallel', name: 'Параллельно', hint: 'Вести несколько веток сразу', words: 'одновременно сразу ветки' },
      { kind: 'wait', name: 'Ожидание', hint: 'Подождать время, дату или событие', words: 'пауза таймер подождать срок дата' },
      { kind: 'goto', name: 'Вернуть назад', hint: 'Отправить заявку на прошлый шаг', words: 'доработка повторить возврат' },
      { kind: 'end', name: 'Закончить', hint: 'Закрыть заявку на этой ветке', words: 'конец финиш завершить закрыть' },
    ],
  },
  {
    name: 'Связь',
    kinds: [
      { kind: 'notify', name: 'Уведомление', hint: 'Сообщить сотруднику или роли', words: 'оповестить напомнить телеграм сообщение' },
      { kind: 'message', name: 'Сообщение клиенту', hint: 'Написать туда, откуда клиент обратился, и дождаться ответа', words: 'чат телеграм ответить покупателю' },
      { kind: 'mail', name: 'Отправить письмо', hint: 'Письмо на любой адрес, с темой, оформлением и вложениями', words: 'почта email рассылка' },
      { kind: 'subprocess', name: 'Другой процесс', hint: 'Запустить процесс внутри процесса', words: 'вложенный запустить блок' },
      { kind: 'tool', name: 'Инструмент сервиса', hint: 'Сделать что-то в подключённом сервисе: календаре, таблице, трекере', words: 'mcp интеграция календарь таблица' },
      { kind: 'http', name: 'Запрос в сервис', hint: 'Отправить или получить данные из другого сервиса', words: 'api вебхук интеграция ссылка' },
      { kind: 'answer', name: 'Ждать ответа сервиса', hint: 'Дождаться оплаты, подписи документа или звонка', words: 'вебхук оплата подпись звонок' },
      { kind: 'action', name: 'Системное действие', hint: 'Собрать ведомость, создать сотрудника и другое', words: 'ведомость зарплата сотрудник доступ команда' },
    ],
  },
]);
/** Шаги, которые можно добавить. Пока ИИ внутри CRM выключен, шага «ИИ» среди них нет. */
export const kindGroups = (ai: boolean): typeof KIND_GROUPS => (ai ? KIND_GROUPS : KIND_GROUPS.map((g) => ({ ...g, kinds: g.kinds.filter((k) => k.kind !== 'ai') })));
const plain = (s: string): string => s.toLowerCase().replaceAll('ё', 'е').trim();
/** Подходит ли набранное: каждое слово должно где-то встретиться. */
export const fitsStep = (about: string, text: string): boolean => plain(text).split(/\s+/).every((w) => plain(about).includes(w));
export const findKinds = (groups: typeof KIND_GROUPS, text: string): typeof KIND_GROUPS =>
  (text.trim() ? groups.map((g) => ({ ...g, kinds: g.kinds.filter((k) => fitsStep(inEvery(() => `${k.name} ${k.hint} ${k.words}`).join(' '), text)) })).filter((g) => g.kinds.length) : groups);
/** Что поставит Enter: сначала шаг, название которого так и начинается, потом тот, у кого так начинается любое слово. «Счёт» это документ, а не «Расчёт». */
export const bestKind = (groups: typeof KIND_GROUPS, text: string): KindInfo | undefined => {
  const starts = (about: string) => ` ${plain(about).replace(/[^\p{L}\p{N}]+/gu, ' ')}`.includes(` ${plain(text)}`);
  const rank = (k: KindInfo) => {
    const names = inEvery(() => k.name);
    return names.some((x) => plain(x).startsWith(plain(text))) ? 0 : names.some(starts) ? 1 : inEvery(() => `${k.hint} ${k.words}`).some(starts) ? 2 : 3;
  };
  return groups.flatMap((g) => g.kinds).sort((a, b) => rank(a) - rank(b))[0];
};
export const KIND_NAME = Object.fromEntries(KIND_GROUPS.flatMap((g) => g.kinds.map((k) => [k.kind, k.name]))) as Record<StepKind, string>;

export function uid(prefix: string): string {
  return prefix + [...crypto.getRandomValues(new Uint8Array(9))].map((b) => (b % 36).toString(36)).join('');
}
export const newBranch = (label: string, rule: Branch['rule']): Branch => ({ id: uid('b'), label, rule, steps: [] });
export const newField = (type: FieldDef['type'] = 'text', name = ''): FormField => ({ id: uid('f'), name, type });

/** Пустой шаг, который человек заполняет в панели справа. */
export function makeStep(kind: StepKind): Step {
  const id = uid('s');
  switch (kind) {
    case 'task':
      return { id, kind, who: null, action: '', form: [], due: { n: 8, unit: 'hour' }, late: 'remind', watchers: [] };
    case 'approval':
      return { id, kind, who: null, action: '', form: [], mode: 'one', due: { n: 1, unit: 'workday' }, reject: null, watchers: [] };
    case 'issue':
      return {
        id, kind, baseId: null, filter: everything, who: null, perTake: 10, perDay: 50, repeat: 'scoped', scope: ['user'], cooldownDays: null, order: 'new',
        returnHours: 24, short: 'partial', exclusive: true, editable: [],
      };
    case 'record':
      return { id, kind, op: 'create', baseId: null, target: 'source', filter: everything, set: [] };
    case 'money':
      return { id, kind, op: 'income', categoryId: null, accountId: null, amount: null, currency: null, rateSetId: null, who: null, comment: '' };
    case 'calc':
      return { id, kind, field: newField('number'), expr: '' };
    case 'code':
      return { id, kind, inputs: [], code: '', outputs: [] };
    case 'calculator':
      return { id, kind, who: null, action: '', calculatorId: null, inputs: [], outputs: [], due: { n: 8, unit: 'hour' }, late: 'remind', watchers: [] };
    case 'convert':
      return { id, kind, amount: null, from: null, to: null, rate: { kind: 'set', setId: null }, markup: 0, field: newField('money', tr('Сумма после пересчёта')), rateField: null };
    case 'http':
      return { id, kind, method: 'GET', url: 'https://', headers: [], body: '', secret: null, save: [], onError: 'stop' };
    case 'tool':
      return { id, kind, connectionId: null, tool: '', inputs: [], save: [], seconds: 30, onError: 'stop' };
    case 'ai':
      return { id, kind, task: '', give: [], talk: 0, fill: [], check: 'unsure', who: null, due: { n: 8, unit: 'hour' }, late: 'remind', watchers: [] };
    case 'condition':
      return { id, kind, question: '', branches: [newBranch(tr('Да'), everything), newBranch(tr('Нет'), null)] };
    case 'parallel':
      return { id, kind, branches: [newBranch(tr('Ветка 1'), null), newBranch(tr('Ветка 2'), null)], join: 'all' };
    case 'each':
      return { id, kind, baseId: null, filter: everything, order: 'old', limit: 1000, sum: null, branches: [newBranch(tr('С каждой строкой'), null)] };
    case 'answer':
      return { id, kind, accept: [], save: [], sign: null, due: { n: 3, unit: 'day' }, branches: [newBranch(tr('Ответ пришёл'), null), newBranch(tr('Не ответили'), null)] };
    case 'total':
      return { id, kind, baseId: null, filter: everything, op: 'count', of: null, field: newField('number') };
    case 'wait':
      return { id, kind, mode: 'time', due: { n: 1, unit: 'day' }, until: null, filter: everything };
    case 'notify':
      return { id, kind, who: null, text: '' };
    case 'message':
      return { id, kind, text: '', files: [], wait: false, reply: null, due: null };
    case 'mail':
      return { id, kind, mailboxId: null, to: null, subject: '', text: '', files: [] };
    case 'paper':
      return { id, kind, paperId: null, row: null, format: 'pdf', field: newField('file', tr('Документ')), rowField: null, consent: null };
    case 'subprocess':
      return { id, kind, processId: null, wait: true, inputs: [] };
    case 'action':
      return { id, kind, action: '', inputs: {} };
    case 'goto':
      return { id, kind, target: null };
    case 'end':
      return { id, kind, label: '', outcome: 'ok' };
  }
}
