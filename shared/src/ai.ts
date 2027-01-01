// Шаг «ИИ»: какие бывают модели, заготовки и правила осторожности. Правила одни на конструктор, публикацию и движок.
import { exprRefs } from './expr.ts';
import { isMasked, type FieldDef, type FieldType } from './fields.ts';
import { mark, tr } from './i18n.ts';
import { textRefs, type ActionStep, type AiStep, type FormField, type Operand, type ProcessDef, type Ref, type Step } from './process.ts';
import { allSteps, branchesOf, closesAfter, fieldsOfStep } from './tree.ts';

/** Что ИИ может заполнить. Людей, строки и файлы он не выбирает: их id он не знает и знать не должен. */
export const AI_FIELDS: FieldType[] = ['text', 'long', 'number', 'money', 'date', 'datetime', 'list', 'multi', 'bool', 'phone', 'email', 'url', 'currency'];
/** Больше стольких сообщений переписки за раз не передаём. */
export const MAX_TALK = 100;

export interface AiModel {
  id: string;
  name: string;
  about: string;
  /** Долларов за миллион токенов: на входе и на выходе. */
  in: number;
  out: number;
  /** Длинный запрос дороже: с какого числа токенов и сколько. */
  long?: { over: number; in: number; out: number };
}
/** Модели Claude и их цены на декабрь 2026. Другую модель и её цену администратор вписывает сам. */
export const CLAUDE_MODELS: AiModel[] = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', about: mark('Самая внимательная из повседневных. Anthropic хранит запросы к ней 30 дней'), in: 4, out: 20 },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', about: mark('Почти такая же, подходит и тем, у кого с Anthropic договор без хранения запросов'), in: 4, out: 20 },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', about: mark('Вдвое дешевле, хороша для писем и документов'), in: 2, out: 10 },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', about: mark('Самая быстрая и дешёвая: темы, срочность, короткие тексты'), in: 0.1, out: 0.5, long: { over: 100_000, in: 0.5, out: 2.5 } },
];
export const DEFAULT_MODEL = CLAUDE_MODELS[0].id;

/** GET /api/ai */
export interface AiSettings {
  /** Выключатель ИИ внутри CRM. Выключен: поставщику не уходит ничего. */
  enabled: boolean;
  provider: 'claude' | 'other';
  /** Только для other: адрес, совместимый с OpenAI, например https://api.example.com/v1. */
  url: string;
  model: string;
  hasKey: boolean;
  /** Предел расхода в месяц, долларов. null: без предела. */
  limit: number | null;
  /** Своя цена за миллион токенов. null: цена из списка. */
  priceIn: number | null;
  priceOut: number | null;
}
export interface AiView extends AiSettings {
  /** Ключ сохранён, но прочитать его нечем: на сервере уже другой файл secret.key. */
  lost: boolean;
  ready: boolean;
  /** Адреса внутренней сети, которые разрешил файл настроек сервера. */
  inner: string[];
  /** Долларов с начала месяца. */
  spent: number;
}
/** GET /api/connections/asks: процесс, автор которого хочет передать наружу личные данные. */
export interface AiAsk {
  processId: string;
  name: string;
  /** 'ai' или id сервиса. */
  target: string;
  to: string;
  fields: { ref: Ref; name: string; allowed: boolean }[];
}
export interface AiUsage {
  month: string;
  total: number;
  /** processId null: пробы из настроек и конструктора. */
  items: { processId: string | null; name: string; calls: number; failed: number; input: number; output: number; cost: number }[];
}
/** GET /api/ai/state?processId=: что знает конструктор. */
export interface AiState {
  enabled: boolean;
  ready: boolean;
  /** Какие личные данные администратор разрешил этому процессу передавать и кому: 'ai' или id сервиса. */
  permits: { target: string; ref: Ref }[];
  /** Правило компании: доход и расход после ответа ИИ записываются без сотрудника. */
  money: boolean;
}

// ——— Заготовки ———

type Draft = Omit<FormField, 'id'>;
export interface AiPreset {
  id: string;
  name: string;
  about: string;
  task: string;
  talk: number;
  check: AiStep['check'];
  fill: Draft[];
}
const options = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));
export const AI_PRESETS: AiPreset[] = [
  {
    id: 'letter', name: mark('Разобрать письмо клиента'), about: mark('Что он хочет, к какому сроку и о каком заказе речь'), talk: 5, check: 'unsure',
    task: mark('Прочитай, что написал клиент, и выпиши суть обращения. Ничего не додумывай: если чего-то в письме нет, оставь поле пустым.'),
    fill: [{ name: mark('Суть обращения'), type: 'long', required: true }, { name: mark('Что нужно сделать'), type: 'long' }, { name: mark('Номер заказа или договора'), type: 'text' }, { name: mark('К какому сроку просят'), type: 'date' }],
  },
  {
    id: 'topic', name: mark('Определить тему и срочность'), about: mark('Чтобы обращение сразу попало к нужному человеку'), talk: 5, check: 'unsure',
    task: mark('Определи тему обращения и насколько оно срочное. Срочно: человек не может пользоваться тем, за что заплатил, теряет деньги или называет срок сегодня.'),
    fill: [
      { name: mark('Тема'), type: 'list', required: true, options: options(mark('Вопрос'), mark('Заказ'), mark('Жалоба'), mark('Возврат'), mark('Другое')) },
      { name: mark('Срочность'), type: 'list', required: true, options: options(mark('Срочно'), mark('Обычно'), mark('Может подождать')) },
    ],
  },
  {
    id: 'document', name: mark('Вытащить данные из чека или договора'), about: mark('Номер, дата, сумма и стороны из файла'), talk: 0, check: 'unsure',
    task: mark('Найди в документе перечисленные значения и перепиши их точно так, как они напечатаны. Неразборчивое не угадывай.'),
    fill: [{ name: mark('Номер документа'), type: 'text' }, { name: mark('Дата документа'), type: 'date' }, { name: mark('Валюта документа'), type: 'currency' }, { name: mark('Сумма документа'), type: 'money', required: true }, { name: mark('Кто выдал'), type: 'text' }],
  },
  {
    id: 'reply', name: mark('Подготовить ответ клиенту'), about: mark('Черновик, который сотрудник прочитает и поправит'), talk: 20, check: 'always',
    task: mark('Напиши ответ клиенту: коротко, вежливо, на его языке. Обещай только то, что прямо следует из данных. Если для ответа чего-то не хватает, напиши, что уточним.'),
    fill: [{ name: mark('Черновик ответа'), type: 'long', required: true }],
  },
  {
    id: 'retell', name: mark('Пересказать переписку'), about: mark('О чём договорились и что осталось сделать'), talk: 50, check: 'never',
    task: mark('Перескажи переписку для сотрудника, который видит её впервые: кто чего хочет, о чём договорились, что обещали и к какому сроку.'),
    fill: [{ name: mark('Коротко о переписке'), type: 'long', required: true }, { name: mark('Что осталось сделать'), type: 'long' }],
  },
  {
    id: 'quality', name: mark('Проверить качество работы'), about: mark('Сверить сделанное с заданием и отметить замечания'), talk: 0, check: 'always',
    task: mark('Сравни сделанную работу с заданием. Перечисли, что не выполнено или выполнено с ошибкой, и предложи решение. Мелочи вкуса замечаниями не считай.'),
    fill: [{ name: mark('Замечания'), type: 'long' }, { name: mark('Предложение'), type: 'list', required: true, options: options(mark('Принять'), mark('Вернуть на доработку')) }],
  },
];

// ——— Что уходит наружу ———

/** Значения заявки, которые увидит ИИ: выбранные поля и подстановки в задании. */
export const aiRefs = (step: Pick<AiStep, 'task' | 'give'>): Ref[] => [...new Set([...step.give, ...textRefs(step.task)])];

const REF = /\b(?:data|row|step)\.[\w@-]+(?:\.[\w@-]+)?|\bclient\.\w+/g;
/** Имя, адрес и телефон клиента это тоже личные данные, хотя полем с такой отметкой они не заданы. */
const CLIENT = ['client.name', 'client.address', 'client.phone'];

/** Добавляет в derived поля, которые посчитаны из подходящих значений. */
function spread(def: ProcessDef, derived: Set<string>, fits: (ref: Ref) => boolean): void {
  const from = (part: unknown) => (JSON.stringify(part ?? null).match(REF) ?? []).some((r) => fits(r));
  const steps = allSteps(def.steps);
  for (let before = -1; before !== derived.size;) {
    before = derived.size;
    for (const f of [...def.form, ...steps.flatMap(fieldsOfStep)]) if (f.default && from(f.default)) derived.add(`data.${f.id}`);
    for (const s of steps) {
      if (s.kind === 'record') for (const x of s.set) if (from(x.value)) derived.add(`step.${s.id}.${x.fieldId}`);
      const source = s.kind === 'calc' ? s.expr : s.kind === 'convert' ? [s.amount, s.rate] : s.kind === 'code' || s.kind === 'calculator' ? s.inputs : undefined;
      if (source !== undefined && from(source)) for (const f of fieldsOfStep(s)) derived.add(`data.${f.id}`);
    }
  }
}

/**
 * Проверяет, стоят ли за значением личные или скрытые данные. Смотрит и на то, что из них посчитано:
 * иначе паспорт ушёл бы наружу под видом поля «Кратко».
 */
export function guarded(def: ProcessDef, field: (ref: Ref) => FieldDef | undefined): (ref: Ref) => 'secret' | 'personal' | null {
  const derived = new Set<string>();
  const direct = (ref: Ref, depth = 0): 'secret' | 'personal' | null => {
    if (CLIENT.includes(ref)) return 'personal';
    const f = field(ref);
    if (f?.type === 'secret') return 'secret';
    if (f?.personal || isMasked(f) || derived.has(ref)) return 'personal';
    if (f?.type === 'formula' && f.expr && depth < 5) {
      const near = ref.slice(0, ref.lastIndexOf('.') + 1);
      return exprRefs(f.expr).some((id) => direct(`${near}${id}`, depth + 1)) ? 'personal' : null;
    }
    return null;
  };
  spread(def, derived, (ref) => direct(ref) !== null);
  return direct;
}

// ——— Решение остаётся за человеком ———

/**
 * Шаги, до которых заявка доходит с ответом ИИ, после которого сотрудник ещё ничего не подтвердил. 'finish': так заявка может и закончиться.
 * from: заявка уже началась с такого ответа, например её запустил другой процесс. answers: шаг приносит ответ ИИ из вложенного процесса.
 * opens и seen: какие шаги считать ответом ИИ и на каких, кроме подтверждения, сотрудник его уже увидел.
 */
export function unconfirmed(def: ProcessDef, from = false, answers: (s: Step) => boolean = () => false, opens: (s: Step) => boolean = (s) => s.kind === 'ai', seen: (s: Step) => boolean = () => false): Set<string> {
  const out = new Set<string>();
  /** Куда заявку возвращают вместе с неподтверждённым ответом. */
  const back = new Set<string>();
  const list = (steps: Step[], open: boolean): boolean => {
    for (const s of steps) {
      open ||= back.has(s.id);
      if (open) out.add(s.id);
      if (opens(s) || answers(s)) open = true;
      else if (seen(s)) open = false;
      else if (s.kind === 'approval') {
        const [yes, no] = s.branches ?? [];
        // Отказ не подтверждает ответ ИИ: в ветке «Отказ» он такой же непроверенный, как и до неё.
        const refused = no ? list(no.steps, open) : false;
        if (no) {
          if (refused && closesAfter(s, no.id)) out.add('finish');
        } else if (open) (s.reject ? back : out).add(s.reject ?? 'finish');
        if (s.who?.kind !== 'external') open = false;
        if (yes) open = list(yes.steps, open);
        if (refused && !closesAfter(s, no.id)) open = true;
      } else if (s.kind === 'goto' || s.kind === 'end') {
        if (open && s.kind === 'end') out.add('finish');
        if (open && s.kind === 'goto' && s.target) back.add(s.target);
        return false;
      } else {
        const inner = branchesOf(s);
        // Ветки могут закончиться по-разному, поэтому хватает одной, где подтверждения не было.
        if (inner.length) open = inner.map((b) => list(b.steps, open)).includes(true) || (s.kind === 'each' && open);
      }
    }
    return open;
  };
  for (let before = -1; before !== back.size;) {
    before = back.size;
    if (list(def.steps, from)) out.add('finish');
  }
  return out;
}

/** «Написать в Телеграм» это сообщение: людей, прав и денег оно не меняет. */
const isTelegram = (s: Step): s is ActionStep & { action: 'telegram.send' } => s.kind === 'action' && s.action === 'telegram.send';
const staffOnly = (to: Operand | undefined): boolean => !!to && 'value' in to && (to.value === 'user' || to.value === 'group');

/** Ответы ИИ, которые появляются в заявке без обязательной проверки: поля своего шага «ИИ» и значения из другого процесса. */
interface Carried { step: Step; id: string; ref: Ref }
const answersIn = (steps: Step[], w: MoveWorld): Carried[] => steps.flatMap((step): Carried[] => {
  if (step.kind === 'ai' && step.check !== 'always') return step.fill.map(({ id }) => ({ step, id, ref: `data.${id}` }));
  if (step.kind === 'subprocess' && step.wait && step.processId) return (w.unseen?.(step.processId) ?? []).map((id) => ({ step, id: '', ref: `step.${step.id}.${id}` }));
  return [];
});
/** Куда ответ доходит, пока его не обязан был увидеть ни один сотрудник, и какие значения из него собраны. */
function trail(def: ProcessDef, a: Carried): { known: Set<string>; open: Set<string> } {
  const known = new Set([a.ref]);
  spread(def, known, (ref) => known.has(ref));
  return { known, open: unconfirmed(def, false, undefined, (s) => s === a.step, (s) => s.kind === 'task' && s.who?.kind !== 'external' && s.form.some((f) => f.id === a.id)) };
}
/** Поля, в которых заявка может закончиться с ответом ИИ, не показанным сотруднику: их заберёт процесс, который её запустил. */
export const unseenFields = (def: ProcessDef, w: MoveWorld = {}): string[] => [...new Set(answersIn(allSteps(def.steps), w).flatMap((a) => {
  const { known, open } = trail(def, a);
  return open.has('finish') ? [...known].filter((ref) => ref.startsWith('data.')).map((ref) => ref.slice(5)) : [];
}))];

/** Сообщения и письма клиенту с ответом ИИ, который по пути к ним не обязан увидеть ни один сотрудник. */
export function unseenByPerson(def: ProcessDef, w: MoveWorld = {}): Set<string> {
  const out = new Set<string>();
  const steps = allSteps(def.steps);
  const parts = steps.flatMap((s) => (s.kind === 'message' ? [{ id: s.id, text: JSON.stringify([s.to, s.text, s.files, s.template?.values]) }] : s.kind === 'mail' ? [{ id: s.id, text: JSON.stringify([s.to, s.subject, s.text, s.files]) }] : isTelegram(s) && !staffOnly(s.inputs.to) ? [{ id: s.id, text: JSON.stringify(s.inputs.text ?? null) }] : []));
  if (!parts.length) return out;
  for (const a of answersIn(steps, w)) {
    const { known, open } = trail(def, a);
    for (const p of parts) if (open.has(p.id) && (p.text.match(REF) ?? []).some((ref) => known.has(ref))) out.add(p.id);
  }
  return out;
}

export interface MoveWorld {
  /** Базы «Сотрудники» и «Ставки»: от их строк зависят люди и зарплаты. */
  baseKey?: (baseId: string) => string | null | undefined;
  /** Двигает ли другой процесс деньги или права, не спросив человека. undefined: знает только сервер. */
  acts?: (processId: string) => boolean;
  /** Такой процесс, который запустит запись в эту базу. */
  wakes?: (baseId: string) => string | null;
  /** Возвращает ли процесс ответ ИИ, который в нём никто не подтвердил. */
  answers?: (processId: string) => boolean;
  /** Поля, в которых процесс возвращает ответ ИИ, не показанный сотруднику. */
  unseen?: (processId: string) => string[];
  /** Компания разрешила записывать доход и расход после ИИ без сотрудника. */
  aiMoney?: boolean;
}
export const bringsAnswer = (w: MoveWorld) => (s: Step): boolean => s.kind === 'subprocess' && s.wait && !!s.processId && !!w.answers?.(s.processId);
/** Шаг двигает деньги, меняет права или людей. Текст объясняет почему, null: нет. */
export function moves(s: Step, w: MoveWorld = {}): string | null {
  if (s.kind === 'money') return w.aiMoney && s.op !== 'accrual' ? null : tr('Этот шаг записывает деньги');
  if (isTelegram(s)) return null;
  // Номер шага модуля: «код модуля:шаг».
  if (s.kind === 'action') return s.action.includes(':') ? tr('Это шаг модуля: система не знает, меняет ли он людей, права или выплаты') : tr('Этот шаг меняет людей, права или выплаты');
  if (s.kind === 'subprocess') return s.processId && w.acts?.(s.processId) ? tr('Процесс, который запускает этот шаг, сам двигает деньги или меняет права') : null;
  if (s.kind === 'record' && s.op !== 'find' && s.baseId) {
    if (['staff', 'salary'].includes(w.baseKey?.(s.baseId) ?? '')) return tr('Этот шаг меняет сотрудников или их ставки');
    const name = w.wakes?.(s.baseId);
    if (name) return tr('Запись в эту базу запускает процесс «{name}», а он двигает деньги или меняет права', { name });
  }
  return null;
}
export const NEEDS_PERSON = mark('Раньше отвечает ИИ, а решения сотрудника между ними нет. Поставьте перед этим шагом «Подтверждение»');
