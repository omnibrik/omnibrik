// Какие значения есть у заявки: список для выбора в конструкторе и типы для проверок.
import { live, tr } from './i18n.ts';
import { isCovered, kindOf, renameFields, SYSTEM_FIELDS, type FieldDef } from './fields.ts';
import type { ActionInfo, ProcessDef, Ref, Step } from './process.ts';
import { MAIL_VALUES } from './mail.ts';
import { allSteps, branchesOf, fieldsOfStep, startBaseId } from './tree.ts';

export type ValueGroup = 'data' | 'row' | 'step' | 'req' | 'our';
export const VALUE_GROUPS: Record<ValueGroup, string> = live({ data: 'Поля заявки', row: 'Строка запуска', step: 'Результаты шагов', req: 'Сама заявка', our: 'Наша компания' });

export interface ValueInfo {
  ref: Ref;
  group: ValueGroup;
  /** id и currencyField это ссылки, name это понятное и неповторимое название. Такое поле подходит редактору условий. */
  field: FieldDef;
  /** Шаг, на котором значение появляется. null: оно есть с самого начала. */
  stepId: string | null;
  /** Шаг «Для каждой строки», внутри которого значение только и существует. */
  inside?: string;
}
export interface ValueWorld {
  base: (id: string) => FieldDef[] | undefined;
  action: (id: string) => ActionInfo | undefined;
  baseName?: (id: string) => string | undefined;
  /** Все поля заявки другого процесса. */
  outputs?: (processId: string) => FieldDef[] | undefined;
  stepName?: (step: Step) => string;
  /** Реквизиты нашей компании: our.name и our.<id поля>. */
  our?: FieldDef[];
  /** Роли сотрудников из полей: их знает сам процесс, а документы и правила комиссий нет. */
  roles?: boolean;
}

export const REQUEST_VALUES: FieldDef[] = live([
  { id: 'req.no', name: 'Номер заявки', type: 'number' },
  { id: 'req.starter', name: 'Автор заявки', type: 'user' },
  { id: 'req.team', name: 'Команда заявки', type: 'team' },
  { id: 'req.created', name: 'Когда создана заявка', type: 'datetime' },
  { id: 'today', name: 'Сегодня', type: 'date' },
  { id: 'now', name: 'Сейчас', type: 'datetime' },
]);
/** Сообщение, с которого началась заявка: старт «Клиент написал». */
export const CLIENT_VALUES: FieldDef[] = live([
  { id: 'client.text', name: 'Что написал клиент', type: 'long' },
  { id: 'client.name', name: 'Имя клиента в канале', type: 'text' },
  { id: 'client.channel', name: 'Канал', type: 'text' },
  { id: 'client.address', name: 'Адрес клиента в канале', type: 'text' },
  { id: 'client.phone', name: 'Телефон клиента, если канал его назвал', type: 'phone' },
  { id: 'client.files', name: 'Файлы клиента', type: 'file' },
]);
/** Есть у компании всегда, остальные реквизиты компания описывает сама. */
export const OUR_NAME: FieldDef = live({ id: 'name', name: 'Название', type: 'text' });
/** Кто и когда выполнил шаг. Собачка отличает их от полей выданной строки. */
export const DONE_BY: FieldDef = live({ id: '@by', name: 'кто выполнил', type: 'user' });
export const DONE_AT: FieldDef = live({ id: '@at', name: 'когда выполнен', type: 'datetime' });
export const GIVEN_TO: FieldDef = live({ id: '@by', name: 'кто получил строки', type: 'user' });
export const GIVEN_AT: FieldDef = live({ id: '@at', name: 'когда выданы строки', type: 'datetime' });
/** Шаг, у которого бывает исполнитель. link: его выполняет человек без входа в CRM, и сотрудника у шага нет. */
export const doneBy = (s: Step): 'staff' | 'link' | null =>
  s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator' ? (s.who?.kind === 'external' ? 'link' : 'staff') : s.kind === 'issue' || (s.kind === 'ai' && s.check !== 'never') ? 'staff' : null;
export const doneValues = (s: Step): FieldDef[] => (!doneBy(s) ? [] : s.kind === 'issue' ? [GIVEN_TO, GIVEN_AT] : doneBy(s) === 'link' ? [DONE_AT] : [DONE_BY, DONE_AT]);
/** Ссылка на исполнителя шага и обратно: по ней работает «Тот, кто выполнил шаг…». */
export const doerRef = (stepId: string): Ref => `step.${stepId}.${DONE_BY.id}`;
export const doerStep = (ref: Ref | null | undefined): string | null => /^step\.([^.]+)\.@by$/.exec(ref ?? '')?.[1] ?? null;
/** Роли сотрудника, который стоит в поле: row.master.@role. Ролей бывает несколько, поэтому сравнивают словом «содержит». У уволенного пусто. */
export const ROLE_OF: FieldDef = live({ id: '@role', name: 'роль', type: 'text', pick: 'role' });
/** «Подтверждение» с веткой «Отказ». */
export const DECISION: FieldDef = live({
  id: 'decision', name: 'решение', type: 'list',
  options: [
    { id: 'ok', label: 'Подтверждено', color: 'green' },
    { id: 'reject', label: 'Отказ', color: 'red' },
  ],
});
export const REPLIED: FieldDef = live({ id: 'replied', name: 'клиент ответил', type: 'bool' });
/** «Отправить письмо»: нет, если получатель отписался от рассылок или письмо не ушло. */
export const MAILED: FieldDef = live({ id: 'sent', name: 'письмо отправлено', type: 'bool' });
/** «Сообщение клиенту» с веткой «Не вышло». */
export const SENT: FieldDef = live({ id: 'sent', name: 'сообщение отправлено', type: 'bool' });
/** Шаг «Создать документ». */
export const PAPER_NUMBER: FieldDef = live({ id: 'number', name: 'номер документа', type: 'text' });
/** Нет, если клиент отказался или не ответил в срок. */
export const PAPER_AGREED: FieldDef = live({ id: 'agreed', name: 'клиент согласен', type: 'bool' });
/** Отличает отказ от молчания: срок вышел или просьбу закрыли, и ответа не было. */
export const PAPER_ANSWERED: FieldDef = live({ id: 'answered', name: 'клиент ответил', type: 'bool' });
/** Итоги шага «Для каждой строки». Собачка отличает их от полей текущей строки. */
export const LOOP_VALUES: FieldDef[] = live([
  { id: '@total', name: 'сколько строк подошло', type: 'number' },
  { id: '@done', name: 'сколько строк обработано', type: 'number' },
  { id: '@failed', name: 'сколько строк с ошибкой', type: 'number' },
  { id: '@skipped', name: 'сколько строк пропущено', type: 'number' },
]);
export const LOOP_CURRENCY: FieldDef = live({ id: '@currency', name: 'валюта суммы', type: 'currency' });
export const loopSum = (money: boolean): FieldDef => ({ id: '@sum', name: tr('сумма по строкам'), type: money ? 'money' : 'number', ...(money ? { currencyField: LOOP_CURRENCY.id } : {}) });
export const isLoopResult = (name: string): boolean => name === '@sum' || name === LOOP_CURRENCY.id || LOOP_VALUES.some((f) => f.id === name);
/** Шаг «Ждать ответа сервиса». Адрес известен ещё до шага: его отправляют сервису заранее. */
export const ANSWER_URL: FieldDef = live({ id: 'url', name: 'адрес для ответа', type: 'url' });
export const ANSWERED: FieldDef = live({ id: 'answered', name: 'ответ пришёл', type: 'bool' });
/** Шаг «Ждать» со сроком: нет, если нужного изменения строки так и не случилось. */
export const CAME: FieldDef = live({ id: 'came', name: 'дождались', type: 'bool' });
/** Шаг «Инструмент сервиса»: false, если сервис не ответил, а заявка всё равно пошла дальше. */
export const CALLED: FieldDef = live({ id: 'called', name: 'сервис выполнил', type: 'bool' });
/** Шаг «ИИ». */
export const BY_PERSON: FieldDef = live({ id: 'person', name: 'ответ проверил человек', type: 'bool' });
export const SUBPROCESS_STATUS: FieldDef = live({
  id: 'status', name: 'чем закончился', type: 'list',
  options: [
    { id: 'done', label: 'Успешно', color: 'green' },
    { id: 'failed', label: 'Неудачно', color: 'red' },
    { id: 'cancelled', label: 'Отменён', color: 'slate' },
  ],
});

/** Фигурные скобки в названии сломали бы подстановки в текстах. */
const clean = (name: string) => name.replace(/[{}]/g, '').trim() || tr('Без названия');

/** Номера шагов, которых по названию не отличить: их место в процессе сверху вниз. У шагов со своим названием номера нет. */
export function stepNumbers(def: ProcessDef, name: (step: Step) => string): Map<string, number> {
  const same = new Map<string, [string, number][]>();
  allSteps(def.steps).forEach((s, i) => {
    const title = clean(name(s));
    same.set(title, [...(same.get(title) ?? []), [s.id, i + 1]]);
  });
  return new Map([...same.values()].filter((list) => list.length > 1).flat());
}

export function processValues(def: ProcessDef, world: ValueWorld): ValueInfo[] {
  const out: ValueInfo[] = [];
  const names = new Map<string, number>();
  const seen = new Set<string>();
  /** Шаги внутри «Для каждой строки»: всё, что они дают, снаружи не видно. */
  const loops = new Map<string, string>();
  for (const s of allSteps(def.steps)) if (s.kind === 'each') for (const b of branchesOf(s)) for (const x of allSteps(b.steps)) loops.set(x.id, s.id);
  const add = (group: ValueGroup, ref: Ref, field: FieldDef, name: string, stepId: string | null, inside = stepId ? loops.get(stepId) : undefined) => {
    if (seen.has(ref)) return;
    // Соседние поля лежат рядом: data.a → data.b, step.x.a → step.x.b.
    const near = (id: string) => `${ref.slice(0, ref.lastIndexOf('.') + 1)}${id}`;
    const { currencyField, showWhen, requiredWhen } = field;
    const links = { ...(currencyField ? { currencyField: near(currencyField) } : {}), ...(showWhen ? { showWhen: renameFields(showWhen, near) } : {}), ...(requiredWhen ? { requiredWhen: renameFields(requiredWhen, near) } : {}) };
    seen.add(ref);
    const base = clean(name);
    const n = (names.get(base) ?? 0) + 1;
    names.set(base, n);
    out.push({ ref, group, stepId, ...(inside ? { inside } : {}), field: { ...field, ...links, id: ref, name: n > 1 ? `${base} (${n})` : base, required: false } });
  };
  /** Поле и, если это связь, поля связанной строки. */
  const deep = (group: ValueGroup, ref: Ref, f: FieldDef, name: string, stepId: string | null) => {
    add(group, ref, f, name, stepId);
    if (f.type === 'link' && f.linkBaseId) for (const x of world.base(f.linkBaseId) ?? []) add(group, `${ref}.${x.id}`, x, `${clean(name)}: ${x.name}`, stepId);
    if (f.type === 'user' && world.roles) add(group, `${ref}.${ROLE_OF.id}`, ROLE_OF, `${clean(name)}: ${ROLE_OF.name}`, stepId);
  };

  for (const f of def.form) deep('data', `data.${f.id}`, f, f.name, null);
  const steps = allSteps(def.steps);
  // Одно и то же поле могут заполнять и внутри, и снаружи: тогда оно доступно везде, поэтому наружные шаги идут первыми.
  for (const s of steps.toSorted((a, b) => Number(loops.has(a.id)) - Number(loops.has(b.id)))) for (const f of fieldsOfStep(s)) if (f.id) deep('data', `data.${f.id}`, f, f.name, s.id);

  const startBase = startBaseId(def);
  if (startBase) {
    const prefix = world.baseName?.(startBase) ?? tr('Строка');
    for (const f of [...(world.base(startBase) ?? []), ...SYSTEM_FIELDS]) deep('row', `row.${f.id}`, f, `${prefix}: ${f.name}`, null);
  }
  if (def.start.kind === 'client') for (const f of CLIENT_VALUES) add('req', f.id, f, f.name, null);
  if (def.start.kind === 'mail') for (const f of MAIL_VALUES) add('req', f.id, f, f.name, null);

  const numbers = world.stepName ? stepNumbers(def, world.stepName) : null;
  for (const s of steps) {
    const own = clean(world.stepName?.(s) ?? (s.title?.trim() || ('action' in s && s.kind !== 'action' ? s.action.replace(/\{\{[^{}]*\}\}/g, '…') : '')));
    const no = numbers?.get(s.id);
    const title = no ? tr('{step}, шаг {no}', { step: own, no }) : own;
    const result = (f: FieldDef) => add('step', `step.${s.id}.${f.id}`, f, `${title}: ${f.name}`, s.id);
    doneValues(s).forEach(result);
    if (s.kind === 'approval' && s.branches) result(DECISION);
    if (s.kind === 'issue') {
      result({ id: 'count', name: tr('сколько строк выдано'), type: 'number' });
      for (const f of (s.baseId && world.base(s.baseId)) || []) if (isCovered(f)) result({ ...f, name: tr('{name} (первая строка)', { name: f.name }) });
    }
    if (s.kind === 'record' && s.baseId) {
      result({ id: 'rowId', name: tr('строка'), type: 'link', linkBaseId: s.baseId });
      for (const f of world.base(s.baseId) ?? []) result(f);
      if (s.owner) result(SYSTEM_FIELDS.find((f) => f.id === '@owner')!);
    }
    if (s.kind === 'subprocess' && s.processId && s.wait) {
      result(SUBPROCESS_STATUS);
      for (const f of world.outputs?.(s.processId) ?? []) result(f);
    }
    if (s.kind === 'action') for (const f of world.action(s.action)?.outputs ?? []) result(f);
    if (s.kind === 'message' && s.wait) result(REPLIED);
    if (s.kind === 'message' && s.branches) result(SENT);
    if (s.kind === 'mail' && (s.bulk || s.branches || loops.has(s.id))) result(MAILED);
    if (s.kind === 'wait' && s.mode === 'change' && s.within) result(CAME);
    if (s.kind === 'paper') result(PAPER_NUMBER);
    if (s.kind === 'paper' && s.consent) { result(PAPER_AGREED); result(PAPER_ANSWERED); }
    if (s.kind === 'tool' && s.onError === 'continue') result(CALLED);
    if (s.kind === 'ai' && s.check === 'unsure') result(BY_PERSON);
    if (s.kind === 'each' && s.baseId) {
      const row = world.baseName?.(s.baseId) ?? tr('Строка');
      const inside = (f: FieldDef, name: string) => add('step', `step.${s.id}.${f.id}`, f, `${row}: ${name}`, s.id, s.id);
      inside({ id: 'rowId', name: '', type: 'link', linkBaseId: s.baseId }, tr('сама строка'));
      for (const f of [...(world.base(s.baseId) ?? []), ...SYSTEM_FIELDS]) inside(f, f.name);
      LOOP_VALUES.forEach(result);
      const sum = s.sum ? out.find((v) => v.ref === s.sum)?.field : undefined;
      const money = sum && kindOf(sum) === 'money';
      if (sum) result(loopSum(!!money));
      if (money) result(LOOP_CURRENCY);
    }
    if (s.kind === 'answer') {
      add('step', `step.${s.id}.url`, ANSWER_URL, `${title}: ${ANSWER_URL.name}`, null);
      result(ANSWERED);
    }
  }
  for (const f of REQUEST_VALUES) add('req', f.id, f, f.name, null);
  if (world.our) for (const f of [OUR_NAME, ...world.our]) add('our', `our.${f.id}`, f, tr('Наша компания: {name}', { name: f.name }), null);
  return out;
}

export const valueMap = (list: ValueInfo[]): Map<Ref, FieldDef> => new Map(list.map((v) => [v.ref, v.field]));
