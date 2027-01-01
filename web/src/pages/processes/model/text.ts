// Процесс простыми словами: подписи карточек, предложения, значения.
import { isDyn, isEmpty, isGroup, kindOf, needsValue, OPS, sumShown, SYSTEM_FIELDS, type Condition, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { limitsPeople, peopleText } from '@crm/shared/choose';
import { exprIn } from '@crm/shared/expr';
import { currencyOf, formatMoney } from '@crm/shared/money';
import { locale, mark, quoted, tr, trParts, type Params } from '@crm/shared/i18n';
import { MAIL_VALUES } from '@crm/shared/mail';
import { count, type Forms } from '@crm/shared/plural';
import type { ApprovalStep, Branch, DateStart, Due, DueUnit, Executor, FormField, IssueStep, Operand, ProcessDef, RecordValue, ScheduleStart, Step, StepDue, TotalStep, WaitStep } from '@crm/shared/process';
import { allSteps, filterBaseId, locate, peopleOf } from '@crm/shared/tree';
import { doerStep } from '@crm/shared/values';
import type { Part } from '../../../ui/kit';
import { KIND_NAME } from './catalog';
import type { Ctx } from './context';
import { toNames } from './tokens';

export const UNITS: Record<DueUnit, Forms> = {
  min: ['минута', 'минуты', 'минут'],
  hour: ['час', 'часа', 'часов'],
  day: ['день', 'дня', 'дней'],
  workday: ['рабочий день', 'рабочих дня', 'рабочих дней'],
};
/** «3 часа» или «3 часа рабочего времени»: на короткий срок рабочие часы влияют сильнее всего. */
const worked = (d: Due, time: string) => (d.work && (d.unit === 'min' || d.unit === 'hour') ? tr('{time} рабочего времени', { time }) : time);
export const dueText = (d: Due) => worked(d, count(d.n, UNITS[d.unit]));
const dueObject = (d: Due) => (d.unit === 'min' ? worked(d, count(d.n, ['минуту', 'минуты', 'минут'])) : dueText(d));
const upToRows = (n: number) => (n === 1 ? tr('1 строку') : tr('до {n} {n|строки|строк|строк}', { n }));

export const joinParts = (parts: Part[]) => parts.map((p) => p.text).join('');
const WEEKLY = [mark('Каждую неделю в понедельник в {time}'), mark('Каждую неделю во вторник в {time}'), mark('Каждую неделю в среду в {time}'), mark('Каждую неделю в четверг в {time}'), mark('Каждую неделю в пятницу в {time}'), mark('Каждую неделю в субботу в {time}'), mark('Каждую неделю в воскресенье в {time}')];
const WEEK_SHORT = [tr('пн'), tr('вт'), tr('ср'), tr('чт'), tr('пт'), tr('сб'), tr('вс')];
const PERCENT: FieldDef = { id: 'share', name: tr('Доля'), type: 'number' };

// ——— Значения ———

export function valueText(ctx: Ctx, field: FieldDef | undefined, value: Json | undefined, near: RowData = {}): string {
  if (isEmpty(value)) return tr('пусто');
  const type = field && kindOf(field);
  const option = (id: Json) => field?.options?.find((o) => o.id === id)?.label ?? tr('удалённый вариант');
  switch (type) {
    case 'money':
      return typeof value === 'number' ? formatMoney(value, currencyOf(field, near)) : String(value);
    case 'number':
      return typeof value === 'number' ? value.toLocaleString(locale(), { maximumFractionDigits: 10 }) : String(value);
    case 'bool':
      return value ? tr('да') : tr('нет');
    case 'list':
      return Array.isArray(value) ? value.map(option).join(', ') : option(value!);
    case 'multi':
      return (Array.isArray(value) ? value : [value!]).map(option).join(', ');
    case 'user':
      return ctx.d.user(String(value))?.name ?? tr('удалённый сотрудник');
    case 'team':
      return ctx.d.team(String(value))?.name ?? tr('удалённая команда');
    case 'date':
      return new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString(locale());
    case 'datetime':
      return new Date(String(value)).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
    case 'link':
    case 'file':
      return Array.isArray(value) && value.length > 1 ? tr('выбрано: {n}', { n: value.length }) : tr('выбрано');
  }
  if (field?.pick) {
    const { d } = ctx;
    const list: { id: string; name: string }[] = { role: d.roles, account: d.accounts, category: d.categories, project: d.projects, rateSet: d.rateSets, kind: d.kinds, base: d.bases, process: d.processes, company: d.companies ?? [], grade: d.grades ?? [], chat: d.telegramGroups ?? [] }[field.pick];
    return list.find((x) => x.id === value)?.name ?? tr('уже удалено');
  }
  return String(value);
}
export const refName = (ctx: Ctx, ref: string): string => ctx.field(ref)?.name ?? { me: tr('Тот, кто получает строки'), 'my.team': tr('Команда того, кто получает') }[ref] ?? tr('удалённое поле');

export function operandText(ctx: Ctx, field: FieldDef | undefined, o: Operand | null | undefined): string {
  if (!o) return '…';
  if ('ref' in o) return refName(ctx, o.ref);
  if ('expr' in o) return exprIn(toNames(o.expr, ctx.values, 'expr')) || '…';
  return isEmpty(o.value) ? '…' : valueText(ctx, field, o.value);
}

const SIGN: Partial<Record<Condition['op'], string>> = { eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' };
function filterText(ctx: Ctx, filter: Filter, find: (id: string) => FieldDef | undefined): string {
  return filter.items
    .map((x) => {
      if (isGroup(x)) return `(${filterText(ctx, x, find)})`;
      const f = find(x.field);
      const name = f?.name ?? tr('удалённое поле');
      if (x.op === 'empty' || x.op === 'filled') return `${name} ${tr(OPS[x.op])}`;
      if (x.op === 'soon' && typeof x.value === 'number') return x.value ? tr('{name}: сегодня или ближайшие {n} {n|день|дня|дней}', { name, n: x.value }) : tr('{name}: сегодня', { name });
      const sum = f && sumShown(filter, x, f);
      const value = isDyn(x.value) ? refName(ctx, x.value.ref) : isEmpty(x.value) ? '…' : valueText(ctx, sum?.field, (sum ?? x).value as Json);
      return `${name} ${SIGN[x.op] ?? tr(OPS[x.op])} ${value}`;
    })
    .join(filter.match === 'all' ? ', ' : ` ${tr('или')} `);
}
const inBase = (ctx: Ctx, baseId: string | null) => (id: string) => [...SYSTEM_FIELDS, ...(ctx.d.base(baseId)?.fields ?? [])].find((f) => f.id === id);

// ——— Кто ———

export function whoPart(ctx: Ctx, who: Executor | null): Part {
  switch (who?.kind) {
    case 'role': {
      const role = ctx.d.role(who.roleId);
      const team = who.team === 'request' || who.team === 'any' ? '' : `, ${ctx.d.team(who.team)?.name ?? tr('удалённая команда')}`;
      if (!role) return { text: tr('Удалённая роль') };
      return { text: who.shift ? tr('{who}, на смене', { who: role.name + team }) : role.name + team, color: role.color };
    }
    case 'user':
      return { text: ctx.d.user(who.userId)?.name ?? tr('Удалённый сотрудник') };
    case 'starter':
      return { text: tr('Автор заявки') };
    case 'lead':
      return { text: who.of === undefined ? tr('Руководитель команды заявки') : tr('Руководитель команды из «{name}»', { name: who.of ? refName(ctx, who.of) : '…' }) };
    case 'ref': {
      const step = doerStep(who.ref);
      return { text: step ? tr('Тот, кто выполнил «{step}»', { step: workName(step, ctx) }) : tr('Сотрудник из «{name}»', { name: refName(ctx, who.ref) }) };
    }
    case 'external':
      return { text: who.label || tr('Человек по ссылке') };
    default:
      return { text: tr('Кто-то') };
  }
}

/** Название шага без исполнителя: иначе два шага, которые делает исполнитель друг друга, называли бы себя без конца. */
function workName(id: string, ctx: Ctx): string {
  const step = locate(ctx.def.steps, id)?.step;
  if (!step) return tr('удалённый шаг');
  return step.title?.trim() || ('action' in step && step.kind !== 'action' && toNames(step.action, ctx.values, 'text').trim()) || (step.kind === 'issue' ? tr('Выдача «{base}»', { base: ctx.world.baseName(step.baseId ?? '') }) : KIND_NAME[step.kind]);
}

const SCOPE_ONCE: Record<string, string> = { user: tr('Один раз на каждого сотрудника'), team: tr('Один раз на каждую команду'), process: tr('Один раз на каждый процесс') };
export const SCOPE_NAME: Record<string, string> = { user: tr('Сотрудник'), team: tr('Команда'), process: tr('Процесс') };
export const scopeName = (ctx: Ctx, key: string) => SCOPE_NAME[key] ?? refName(ctx, key);

export function repeatText(ctx: Ctx, step: IssueStep): string {
  if (step.repeat === 'once') return tr('Один раз, потом больше никому');
  if (step.repeat === 'free') return tr('Можно выдавать повторно');
  if (!step.scope.length) return tr('Не выбрано, где не повторять');
  if (step.scope.length === 1) return SCOPE_ONCE[step.scope[0]] ?? tr('Один раз на каждое значение «{name}»', { name: refName(ctx, step.scope[0]) });
  return tr('Один раз на сочетание: {list}', { list: step.scope.map((k) => scopeName(ctx, k).toLowerCase()).join(' + ') });
}

// ——— Шаги ———

/** Фраза, где роль стоит на своём месте и остаётся цветной. */
const phraseParts = (text: string, who: Part, params?: Params): Part[] => trParts<Part>(text, { who }, params).map((x) => (typeof x === 'string' ? { text: x } : x));

/** «3 часа» или «к дате „Крайний срок“». */
const stepDue = (d: StepDue | null, ctx: Ctx): string | undefined => (!d ? undefined : 'ref' in d ? tr('до «{name}»', { name: d.ref ? refName(ctx, d.ref) : '…' }) : d.shift ? tr('{time} смены', { time: dueText(d) }) : dueText(d));

export interface Info {
  label: string;
  color?: string;
  title: Part[];
  detail?: string;
  aside?: string;
}
/** «Остаток: отнять 5, не меньше 0». */
function setText(ctx: Ctx, x: RecordValue, f: FieldDef | undefined): string {
  const name = f?.name ?? '…';
  if (x.op === 'clear') return tr('{name}: очистить', { name });
  const value = operandText(ctx, f, x.value);
  const text = x.op === 'add' ? tr('{name}: прибавить {value}', { name, value }) : x.op === 'sub' ? tr('{name}: отнять {value}', { name, value }) : `${name} = ${value}`;
  return x.min ? tr('{text}, не меньше {min}', { text, min: operandText(ctx, f, x.min) }) : text;
}
function totalText(step: TotalStep, base: string, name: string): string {
  switch (step.op) {
    case 'count': return tr('Сколько строк в базе {base}', { base });
    case 'sum': return tr('Сумма «{name}» в базе {base}', { name, base });
    case 'avg': return tr('Среднее «{name}» в базе {base}', { name, base });
    case 'min': return tr('Наименьшее «{name}» в базе {base}', { name, base });
    case 'max': return tr('Наибольшее «{name}» в базе {base}', { name, base });
    case 'first': return tr('Первое «{name}» в базе {base}', { name, base });
    case 'last': return tr('Последнее «{name}» в базе {base}', { name, base });
  }
}
/** Подпись ветки. У ветки с долей видно, сколько заявок в неё попадёт. */
export function branchText(b: Branch, ctx: Ctx): string {
  if (!b.share) return b.label;
  return 'value' in b.share ? tr('{name}, {n}% заявок', { name: b.label, n: operandText(ctx, PERCENT, b.share) }) : tr('{name}, часть заявок', { name: b.label });
}
/** Та же ветка в пересказе текстом. */
export function branchLine(step: Step, b: Branch, ctx: Ctx): string {
  if (step.kind !== 'condition') return b.label;
  if (!b.share) return tr('Если «{name}»', { name: b.label });
  const n = operandText(ctx, PERCENT, b.share);
  return 'value' in b.share ? tr('Если «{name}», для {n}% таких заявок', { name: b.label, n }) : tr('Если «{name}», для части таких заявок. Сколько процентов: {n}', { name: b.label, n });
}

const formNames = (form: FormField[]) => (form.length ? tr('Заполняет: {list}', { list: form.map((f) => f.name || tr('без названия')).join(', ') }) : undefined);

/** Что можно выбрать в полях формы: по строке на каждое поле, где выбирать можно не всё. */
export const choiceLines = (form: FormField[], ctx: Ctx): string[] => form.flatMap((f) => {
  const name = f.name || tr('без названия');
  if (f.type === 'link' && f.where?.items.length) return tr('«{name}»: только строки, где {rule}', { name, rule: filterText(ctx, f.where, inBase(ctx, f.linkBaseId ?? null)) });
  if (f.type === 'user' && limitsPeople(f.people)) return tr('«{name}»: можно выбрать не всех. {who}', { name, who: peopleText(f.people, { role: (id) => ctx.d.role(id)?.name, team: (id) => ctx.d.team(id)?.name }) });
  return f.type === 'bool' && f.onlyYes ? tr('«{name}»: подходит только «Да»', { name }) : [];
});

function refusalText(step: ApprovalStep, ctx: Ctx): string {
  if (step.branches) return step.afterReject === 'next' ? tr('После отказа заявка идёт дальше') : tr('После отказа заявка закрывается');
  return step.reject ? tr('Отказ: вернуть на «{reject}»', { reject: shortName(step.reject, ctx) }) : tr('Отказ: заявка закрывается');
}

/** За какой строкой следит «Ждать». Строка запуска понятна и без слов. */
function watchedText(step: WaitStep, ctx: Ctx): string | undefined {
  const target = step.target ?? 'source';
  if (!step.baseId || target === 'source') return undefined;
  const base = ctx.world.baseName(step.baseId);
  const row = target === 'issued' ? tr('Выданные строки базы «{base}»', { base }) : target.startsWith('ref:') ? tr('Строка базы «{base}» из поля «{name}»', { base, name: refName(ctx, target.slice(4)) }) : tr('Строка базы «{base}» из шага «{step}»', { base, step: shortName(target.slice(5), ctx) });
  return step.rows === 'any' ? tr('{row}, достаточно одной', { row }) : row;
}
/** Всё, что видно на карточке шага. */
export function describe(step: Step, ctx: Ctx): Info {
  const info = plainInfo(step, ctx);
  return step.title ? { ...info, title: [{ text: step.title }] } : info;
}
function plainInfo(step: Step, ctx: Ctx): Info {
  const label = KIND_NAME[step.kind];
  const base = 'baseId' in step ? (step.baseId ? quoted(ctx.world.baseName(step.baseId)) : '…') : '';
  switch (step.kind) {
    case 'task':
    case 'approval': {
      const who = whoPart(ctx, step.who);
      const wait = step.kind === 'approval';
      return {
        label: step.who === null ? (wait ? tr('Кто подтверждает?') : tr('Кто делает?')) : who.text, color: who.color,
        title: [{ text: toNames(step.action, ctx.values, 'text') || (wait ? tr('подтверждает') : tr('выполняет задачу')) }],
        detail: wait ? refusalText(step, ctx) : formNames(step.form),
        aside: stepDue(step.due, ctx),
      };
    }
    case 'calculator': {
      const who = whoPart(ctx, step.who);
      const item = ctx.calculators.find((c) => c.id === step.calculatorId);
      return {
        label: step.who === null ? tr('Кто считает?') : who.text, color: who.color,
        title: [{ text: toNames(step.action, ctx.values, 'text') || (item ? tr('заполняет калькулятор «{name}»', { name: item.name }) : tr('заполняет калькулятор')) }],
        detail: step.outputs.length ? tr('Сохраняет: {list}', { list: step.outputs.map((x) => x.field.name || '…').join(', ') }) : undefined,
        aside: stepDue(step.due, ctx),
      };
    }
    case 'code':
      return {
        label, title: [{ text: step.outputs.length ? tr('Считает: {list}', { list: step.outputs.map((x) => x.field.name || '…').join(', ') }) : tr('Считает по своим правилам') }],
        detail: step.inputs.length ? tr('Берёт: {list}', { list: step.inputs.map((x) => ('ref' in x.value && x.value.ref ? refName(ctx, x.value.ref) : x.name)).join(', ') }) : undefined,
      };
    case 'issue':
      return { label, title: phraseParts('{who} получает {rows} из {base}', whoPart(ctx, step.who), { rows: upToRows(step.perTake), base }), detail: step.renew ? tr('{repeat}. Если заявка вернулась, прежние строки забирают и выдают заново', { repeat: repeatText(ctx, step) }) : repeatText(ctx, step) };
    case 'record': {
      const find = inBase(ctx, step.baseId);
      return {
        label, title: [{ text: { create: tr('Создать строку в {base}', { base }), update: tr('Изменить строку в {base}', { base }), find: tr('Найти строку в {base}', { base }) }[step.op] }],
        detail: (step.op === 'find' ? filterText(ctx, step.filter, find) : [...step.set.map((s) => setText(ctx, s, find(s.fieldId))), ...(step.owner ? [step.owner.kind === 'role' ? tr('отвечает следующий по очереди: {who}', { who: whoPart(ctx, step.owner).text }) : tr('отвечает: {who}', { who: whoPart(ctx, step.owner).text })] : [])].join(', ')) || undefined,
      };
    }
    case 'money': {
      const category = ctx.d.category(step.categoryId)?.name ?? tr('статья не выбрана');
      const amount: FieldDef = { id: 'a', name: tr('Сумма'), type: 'money', currency: (step.currency && 'value' in step.currency && String(step.currency.value ?? '')) || (step.op === 'accrual' ? undefined : ctx.d.account(step.accountId)?.currency) };
      return {
        label, title: step.op === 'accrual' ? phraseParts('Начислить к зарплате: {who}', whoPart(ctx, step.who)) : [{ text: step.op === 'income' ? tr('Записать доход: {category}', { category }) : tr('Записать расход: {category}', { category }) }],
        detail: !step.amount ? undefined : 'ref' in step.amount ? tr('Сумма из «{name}»', { name: refName(ctx, step.amount.ref) }) : tr('Сумма: {sum}', { sum: operandText(ctx, amount, step.amount) }),
      };
    }
    case 'calc':
      return { label, title: [{ text: tr('Посчитать «{name}»', { name: step.field.name || tr('результат') }) }], detail: exprIn(toNames(step.expr, ctx.values, 'expr')) || undefined };
    case 'convert': {
      const currency: FieldDef = { id: 'c', name: tr('Валюта'), type: 'currency' };
      const amount = step.amount && 'ref' in step.amount ? quoted(refName(ctx, step.amount.ref)) : step.amount ? operandText(ctx, { ...currency, type: 'money', ...(step.from && 'value' in step.from ? { currency: String(step.from.value ?? '') } : {}) }, step.amount) : '…';
      const to = !step.to ? '…' : 'ref' in step.to ? quoted(refName(ctx, step.to.ref)) : operandText(ctx, currency, step.to);
      const set = step.rate.kind === 'set' ? step.rate.setId : null;
      const rate = step.rate.kind === 'value' ? tr('По курсу «{name}»', { name: operandText(ctx, { ...currency, type: 'number' }, step.rate.value) }) : tr('По курсу «{name}»', { name: (set ? ctx.d.rateSets.find((s) => s.id === set) : ctx.d.rateSets.find((s) => s.key === 'main'))?.name ?? tr('Основной') });
      return { label, title: [{ text: step.amount || step.to ? tr('Пересчитать {amount} в {to}', { amount, to }) : tr('Пересчитать сумму в другую валюту') }], detail: [rate, step.markup && tr('наценка {n}%', { n: step.markup }), step.rateField && tr('курс сохраняется')].filter(Boolean).join(', ') };
    }
    case 'http': {
      const host = /^https?:\/\/([^/?#{]+)/.exec(step.url)?.[1];
      return { label, title: [{ text: step.method === 'GET' ? (host ? tr('Получить данные из {host}', { host }) : tr('Получить данные из другого сервиса')) : host ? tr('Отправить данные в {host}', { host }) : tr('Отправить данные в другой сервис') }], detail: step.save.length ? tr('Сохранить: {list}', { list: step.save.map((s) => s.field.name || '…').join(', ') }) : undefined };
    }
    case 'tool': {
      const service = ctx.services.find((s) => s.id === step.connectionId);
      const tool = service?.tools.find((t) => t.name === step.tool);
      return {
        label: service?.name ?? label, title: [{ text: tool?.title || step.tool || tr('Что сделать в сервисе?') }],
        detail: [tool?.changes && tr('Меняет данные в сервисе'), step.save.length && tr('Сохраняет: {list}', { list: step.save.map((x) => x.field.name || '…').join(', ') })].filter(Boolean).join('. ') || undefined,
      };
    }
    case 'ai':
      return {
        label, title: [{ text: step.fill.length ? tr('Заполнить: {list}', { list: step.fill.map((f) => f.name || '…').join(', ') }) : tr('Что должен сделать ИИ?') }],
        detail: { unsure: tr('Если не уверен, проверит человек'), always: tr('Ответ проверит человек'), never: tr('Без проверки человеком') }[step.check], aside: step.check === 'never' ? undefined : stepDue(step.due, ctx),
      };
    case 'notify': {
      const who = whoPart(ctx, step.who);
      return { label: step.who === null ? tr('Кому сообщить?') : who.text, color: who.color, title: [{ text: tr('получает уведомление') }], detail: step.text ? quoted(toNames(step.text, ctx.values, 'text')) : undefined };
    }
    case 'message':
      return {
        label, title: [{ text: typeof step.to === 'string' ? tr('Написать клиенту из «{name}»', { name: step.to ? refName(ctx, step.to) : '…' }) : step.wait ? tr('Написать клиенту и ждать ответа') : tr('Написать клиенту') }],
        detail: [step.text && quoted(toNames(step.text, ctx.values, 'text')), step.wait && (step.due ? tr('ждать {due}', { due: dueObject(step.due) }) : typeof step.to === 'string' && tr('ждать ответа'))].filter(Boolean).join(', ') || undefined,
      };
    case 'mail': {
      const to = !step.to ? tr('кому?') : 'ref' in step.to ? quoted(refName(ctx, step.to.ref)) : 'value' in step.to ? String(step.to.value || '') || tr('кому?') : '…';
      return { label: step.bulk ? tr('Рассылка') : label, title: [{ text: tr('Письмо: {to}', { to }) }], detail: step.subject ? quoted(toNames(step.subject, ctx.values, 'text')) : undefined };
    }
    case 'paper': {
      const paper = step.paperId ? ctx.world.paper?.(step.paperId) : undefined;
      return {
        label, title: [{ text: paper ? tr('Создать «{name}»', { name: paper.name }) : tr('Какой документ создать?') }],
        detail: [step.field && tr('Файл в поле «{name}»', { name: step.field.name || '…' }), step.consent && tr('ждать согласия клиента {time}', { time: dueObject(step.consent.due ?? { n: 14, unit: 'day' }) })].filter(Boolean).join(', ') || undefined,
      };
    }
    case 'wait': {
      if (step.mode !== 'change') return { label, title: [{ text: step.mode === 'time' ? tr('Подождать {due}', { due: dueObject(step.due) }) : tr('Ждать до даты «{name}»', { name: step.until ? refName(ctx, step.until) : '…' }) }] };
      const when = filterText(ctx, step.filter, inBase(ctx, filterBaseId(ctx.def, step)));
      return { label, title: [{ text: when ? tr('Ждать, пока {when}', { when }) : tr('Ждать, пока строка изменится') }], detail: watchedText(step, ctx), aside: step.within ? dueText(step.within) : undefined };
    }
    case 'subprocess':
      return { label, title: [{ text: step.processId ? tr('Запустить «{process}»', { process: ctx.world.processName(step.processId) }) : tr('Запустить процесс') }], detail: step.wait ? tr('Дальше после его завершения') : tr('Дальше сразу, не дожидаясь') };
    case 'action': {
      const a = ctx.world.action(step.action);
      return { label, title: [{ text: a?.name ?? tr('Какое действие выполнить?') }], detail: a?.about };
    }
    case 'goto':
      return { label, title: [{ text: step.target ? shortName(step.target, ctx) : tr('Куда вернуть?') }] };
    case 'end':
      return { label, title: [{ text: step.label || tr('Конец') }] };
    case 'condition':
      return { label, title: [{ text: step.question || tr('Что проверяем?') }] };
    case 'parallel':
      return { label, title: [{ text: tr('Одновременно') }] };
    case 'each': {
      const when = filterText(ctx, step.filter, inBase(ctx, step.baseId));
      const limit = tr('Не больше {n} {n|строки|строк|строк}', { n: step.limit });
      return { label, title: [{ text: step.baseId ? tr('Для каждой строки базы {base}', { base }) : tr('Для каждой строки базы') }], detail: when ? tr('{when}. {limit}', { when, limit }) : limit };
    }
    case 'answer': {
      const fits = step.accept.map((x) => `${x.path || '…'} ${SIGN[x.op] ?? tr(OPS[x.op])}${needsValue(x.op) ? ` ${isDyn(x.value) ? refName(ctx, x.value.ref) : valueText(ctx, undefined, x.value)}` : ''}`).join(', ');
      return { label, title: [{ text: tr('Дождаться ответа сервиса') }], detail: fits ? tr('Подходит ответ: {fits}', { fits }) : tr('Подходит любой ответ'), aside: step.due ? dueText(step.due) : undefined };
    }
    case 'total': {
      const find = inBase(ctx, step.baseId);
      const when = filterText(ctx, step.filter, find);
      const what = totalText(step, step.baseId ? base : '…', find(step.of ?? '')?.name ?? '…');
      return { label, title: [{ text: tr('Посчитать «{name}»', { name: step.field.name || '…' }) }], detail: when ? tr('{what}, где {when}', { what, when }) : what };
    }
  }
}

/** Полное предложение о шаге: «Джун выполняет задачу на сервисе». */
export function sentence(step: Step, ctx: Ctx): Part[] {
  const info = describe(step, ctx);
  if (step.kind === 'goto') return [{ text: tr('Вернуть на шаг «{title}»', { title: joinParts(info.title) }) }];
  if (step.kind === 'end') return [{ text: step.label ? tr('Заявка закрыта: {label}', { label: step.label.toLowerCase() }) : tr('Заявка закрыта') }];
  if (step.title) return info.title;
  if ('who' in step && step.who?.kind === 'ref' && doerStep(step.who.ref) && step.kind !== 'money' && step.kind !== 'issue' && step.kind !== 'ai') return phraseParts('{who}, {what}', whoPart(ctx, step.who), { what: joinParts(info.title) });
  if (step.kind === 'task' || step.kind === 'approval' || step.kind === 'calculator' || step.kind === 'notify') return [whoPart(ctx, step.who), { text: ' ' }, ...info.title];
  return info.title;
}
function shortName(id: string, ctx: Ctx): string {
  const place = locate(ctx.def.steps, id);
  return place && place.step.kind !== 'goto' ? joinParts(sentence(place.step, ctx)) : tr('удалённый шаг');
}

function scheduleText(s: ScheduleStart): string {
  const { time } = s;
  const n = s.n ?? 1;
  const days = s.days?.map((d) => WEEK_SHORT[d - 1]).join(', ');
  switch (s.every) {
    case 'min':
    case 'hour': {
      const often = s.every === 'min' ? tr('Каждые {n} {n|минуту|минуты|минут}', { n }) : n === 1 ? tr('Каждый час') : tr('Каждые {n} {n|час|часа|часов}', { n });
      return s.workdays ? tr('{often} по рабочим дням', { often }) : days ? tr('{often}, дни недели: {days}', { often, days }) : often;
    }
    case 'day':
      return s.workdays ? tr('Каждый рабочий день в {time}', { time }) : days ? tr('Каждую неделю: {days} в {time}', { days, time }) : tr('Каждый день в {time}', { time });
    case 'week':
      return days ? tr('Каждую неделю: {days} в {time}', { days, time }) : tr(WEEKLY[s.day - 1] ?? 'Каждую неделю в {time}', { time });
    case 'month': {
      const day = s.last ? tr('В последний день месяца в {time}', { time }) : tr('Каждый месяц, {day}-го числа в {time}', { day: s.day, time });
      return s.workdays ? tr('{day}, только в рабочий день', { day }) : day;
    }
  }
}
function dateStartText(s: DateStart, name: string, base: string): string {
  const { n, unit, dir } = s.shift;
  const span = { min: tr('{n} {n|минуту|минуты|минут}', { n }), hour: tr('{n} {n|час|часа|часов}', { n }), day: tr('{n} {n|день|дня|дней}', { n }), workday: tr('{n} {n|рабочий день|рабочих дня|рабочих дней}', { n }), week: tr('{n} {n|неделю|недели|недель}', { n }), month: tr('{n} {n|месяц|месяца|месяцев}', { n }) }[unit];
  const when = !n ? tr('В день «{name}» строки базы «{base}»', { name, base }) : dir === 'before' ? tr('За {span} до «{name}» строки базы «{base}»', { span, name, base }) : tr('Через {span} после «{name}» строки базы «{base}»', { span, name, base });
  const at = s.time ? tr('{when} в {time}', { when, time: s.time }) : when;
  const often = s.yearly ? tr('{when}, каждый год', { when: at }) : at;
  return !s.missed ? often : dir === 'before' ? tr('{when}, а если осталось меньше, то сразу', { when: often }) : tr('{when}, а если этот день уже прошёл, то сразу', { when: often });
}

const withWhen = (text: string, when: string) => (when ? `${text}: ${when}` : text);
export function startParts(ctx: Ctx): Part[] {
  const { start } = ctx.def;
  switch (start.kind) {
    case 'button':
      return [{ text: tr('Сотрудник запускает кнопкой') }];
    case 'row': {
      const base = start.baseId ? ctx.world.baseName(start.baseId) : '…';
      const when = filterText(ctx, start.filter, inBase(ctx, start.baseId));
      return [{ text: withWhen(start.on === 'create' ? tr('Появилась строка в «{base}»', { base }) : tr('Изменилась строка в «{base}»', { base }), when) }];
    }
    case 'schedule':
      return [{ text: scheduleText(start) }];
    case 'date': {
      const find = inBase(ctx, start.baseId);
      const when = filterText(ctx, start.filter, find);
      const text = dateStartText(start, find(start.field)?.name ?? '…', start.baseId ? ctx.world.baseName(start.baseId) : '…');
      return [{ text: withWhen(text, when) }];
    }
    case 'link':
      return [{ text: tr('Человек открывает ссылку и заполняет форму') }];
    case 'webhook':
      return [{ text: start.accept?.length ? tr('Другой сервис присылает данные, подходит не каждое сообщение') : tr('Другой сервис присылает данные') }];
    case 'mail': {
      const when = filterText(ctx, start.filter, (id) => MAIL_VALUES.find((f) => f.id === id));
      const text = start.on === 'first' ? tr('Человек впервые написал на почту') : tr('Пришло письмо');
      return [{ text: withWhen(text, when) }];
    }
    case 'client':
      return [{ text: withWhen(start.on === 'first' ? tr('Клиент начал переписку') : tr('Клиент написал'), start.words.length ? tr('есть слова {list}', { list: start.words.join(', ') }) : '') }];
  }
}

/** Роли, которые участвуют в процессе, в порядке появления. */
export function rolesIn(def: ProcessDef): string[] {
  const out = new Set<string>();
  for (const w of allSteps(def.steps).flatMap(peopleOf)) if (w.kind === 'role') out.add(w.roleId);
  return [...out];
}

export function spanText(minutes: number): string {
  if (minutes < 60) return tr('{minutes} мин', { minutes });
  if (minutes < 1440) {
    const [h, m] = [Math.floor(minutes / 60), minutes % 60];
    return m ? tr('{h} ч {m} мин', { h, m }) : tr('{h} ч', { h });
  }
  const d = Math.floor(minutes / 1440);
  return count(d, UNITS.day);
}
