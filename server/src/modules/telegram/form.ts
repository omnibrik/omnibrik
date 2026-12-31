// Форма в переписке: по одному вопросу, с возвратом назад и отменой. Одна и та же для сотрудника и для клиента.
// Проверяет ответы сервер CRM, когда форма отправлена. Здесь только то, без чего нельзя задать следующий вопрос.
import { answered } from '@crm/shared/choose';
import { fieldStates, isComputed, isCovered, isEmpty, parseValue, type FieldDef, type FieldType, type Json, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { currencyLabel, currencyOf, formatMoney } from '@crm/shared/money';
import type { FormField } from '@crm/shared/process';
import { shortId } from '../../core/security.ts';
import { loadWorkdays, nextDate, zoned } from '../engine/time.ts';
import type { Button } from './net.ts';
import { readState, saveState, takeState, type Talk } from './talk.ts';

export type Goal =
  | { do: 'complete' | 'approve'; taskId: string }
  | { do: 'start'; processId: string }
  | { do: 'client'; token: string };
export interface FormState {
  kind: 'form';
  /** Кнопки прошлой формы этой не управляют. */
  id: string;
  goal: Goal;
  title: string;
  form: FormField[];
  /** Что уже известно: по нему считаются условия показа и валюта. */
  base: RowData;
  data: RowData;
  names: Record<string, string>;
  /** Вопросы, на которые уже ответили, по порядку. */
  passed: string[];
  /** Какой вопрос задан. null: ответы на проверке. */
  at: string | null;
  /** Номер вопроса: кнопки под прежними вопросами не действуют. */
  turn: number;
  messageId: number | null;
  /** Показывать значения, которые уже есть в заявке. */
  shown: boolean;
}

const SIMPLE: FieldType[] = ['text', 'long', 'number', 'money', 'date', 'list', 'bool', 'file', 'phone', 'email', 'url'];
const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 40;
const MAX_FILES = 10;
/**
 * Можно ли заполнить форму в переписке. own: человек вписывает сведения о себе сам, поэтому личные поля ему открыты.
 * Сотруднику нет: чужие личные данные не должны проходить через Телеграм ни в какую сторону.
 */
export function simpleForm(form: FormField[], own = false): boolean {
  const list = form.filter((f) => !isComputed(f));
  return list.length <= MAX_QUESTIONS && list.every((f) => SIMPLE.includes(f.type) && !f.stay && !f.pick && (own || (!f.personal && !isCovered(f))) && (f.type !== 'list' || (!!f.options?.length && f.options.length <= MAX_OPTIONS)));
}

const known = (s: FormState): RowData => ({ ...s.base, ...s.data });
const states = (s: FormState) => fieldStates(s.form, known(s));
const questions = (s: FormState): FormField[] => {
  const { hidden } = states(s);
  return s.form.filter((f) => !isComputed(f) && !hidden.has(f.id));
};
const field = (s: FormState): FormField | undefined => s.form.find((f) => f.id === s.at);
const nextId = (s: FormState): string | null => questions(s).find((f) => !s.passed.includes(f.id))?.id ?? null;

export async function startForm(t: Talk, o: Pick<FormState, 'goal' | 'title' | 'form' | 'base' | 'shown'>): Promise<void> {
  const old = await readState<FormState>(t.sql, t.bot, t.from.id);
  if (old?.kind === 'form') await t.settle(old.messageId);
  const s: FormState = { kind: 'form', id: shortId(), ...o, data: {}, names: {}, passed: [], at: null, turn: 0, messageId: null };
  s.at = nextId(s);
  await ask(t, s);
}

const dayText = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC' });
function valueText(s: FormState, f: FieldDef, v: Json | undefined): string {
  if (isEmpty(v)) return tr('не заполнено');
  switch (f.type) {
    case 'money': return typeof v === 'number' ? formatMoney(v, currencyOf(f, known(s))) : String(v);
    case 'number': return Number(v).toLocaleString(locale(), { maximumFractionDigits: 10 });
    case 'bool': return v ? tr('Да') : tr('Нет');
    case 'list': return f.options?.find((o) => o.id === v)?.label ?? String(v);
    case 'date': return dayText(String(v));
    case 'file': return (v as string[]).map((id) => s.names[id] ?? tr('Файл')).join(', ');
    default: return String(v);
  }
}
function how(s: FormState, f: FormField): string {
  switch (f.type) {
    case 'number': return tr('Напишите число.');
    case 'money': return tr('Напишите сумму, {currency}.', { currency: currencyLabel(currencyOf(f, known(s))) || tr('числом') });
    case 'date': return tr('Напишите дату, например 25.12.2026.');
    case 'list': return tr('Выберите вариант.');
    case 'bool': return tr('Да или нет?');
    case 'file': return tr('Пришлите файл или фото.');
    case 'phone': return tr('Напишите телефон с кодом страны или пришлите контакт.');
    case 'email': return tr('Напишите адрес почты.');
    case 'url': return tr('Пришлите ссылку.');
    default: return tr('Напишите ответ сообщением.');
  }
}

/** Задаёт текущий вопрос или показывает ответы перед отправкой. */
export async function ask(t: Talk, s: FormState, problem?: string): Promise<void> {
  await t.settle(s.messageId);
  s.turn++;
  const data = (act: string) => `f:${s.id}:${s.turn}:${act}`;
  const f = field(s);
  const nav: Button[] = [...(s.passed.length ? [{ text: tr('Назад'), data: data('back') }] : []), { text: tr('Отмена'), data: data('stop') }];
  if (!f) {
    const lines = questions(s).map((x) => `${x.name}: ${x.personal || isCovered(x) ? (isEmpty(s.data[x.id]) ? tr('не заполнено') : tr('заполнено')) : s.data[x.id] === undefined && !isEmpty(s.base[x.id]) ? tr('без изменений') : valueText(s, x, s.data[x.id])}`);
    s.messageId = await t.say([...(problem ? [problem, ''] : []), s.title, ...(lines.length ? ['', tr('Проверьте ответы:'), ...lines] : [])].join('\n'), { buttons: [[{ text: tr('Отправить'), data: data('send') }], nav] });
    return void (await saveState(t.sql, t.bot, t.from.id, s));
  }
  const all = questions(s);
  const must = states(s).required.has(f.id);
  const had = s.data[f.id] === undefined && !isEmpty(s.base[f.id]);
  const files = f.type === 'file' ? ((s.data[f.id] as string[] | undefined) ?? []) : [];
  const buttons: Button[][] = [];
  if (f.type === 'list') for (const [i, o] of f.options!.entries()) buttons.push([{ text: o.label, data: data(`v${i}`) }]);
  if (f.type === 'bool') buttons.push([{ text: tr('Да'), data: data('v1') }, { text: tr('Нет'), data: data('v0') }]);
  if (f.type === 'date') buttons.push([{ text: tr('Сегодня'), data: data('v0') }, { text: tr('Завтра'), data: data('v1') }]);
  if (files.length) buttons.push([{ text: tr('Дальше'), data: data('next') }]);
  else if (had) buttons.push([{ text: tr('Оставить как есть'), data: data('next') }]);
  else if (!must) buttons.push([{ text: tr('Пропустить'), data: data('skip') }]);
  buttons.push(nav);
  const lines = [
    ...(problem ? [problem, ''] : []), ...(s.passed.length ? [] : [s.title, '']), tr('Вопрос {n} из {total}. {name}', { n: all.indexOf(f) + 1, total: all.length, name: f.name }), ...(f.hint ? [f.hint] : []),
    files.length ? tr('Получено: {n} {n|файл|файла|файлов}. Пришлите ещё или нажмите «Дальше».', { n: files.length }) : how(s, f),
    ...(had && s.shown ? [tr('Сейчас: {value}', { value: valueText(s, f, s.base[f.id]) })] : []),
  ];
  s.messageId = await t.say(lines.join('\n'), { buttons });
  await saveState(t.sql, t.bot, t.from.id, s);
}
async function forward(t: Talk, s: FormState): Promise<void> {
  if (s.at && !s.passed.includes(s.at)) s.passed.push(s.at);
  s.at = nextId(s);
  await ask(t, s);
}

/** Ответ сообщением. */
export async function answerText(t: Talk, s: FormState, text: string): Promise<void> {
  const f = field(s);
  if (!f) return ask(t, s, tr('Нажмите «Отправить» или вернитесь назад.'));
  if (f.type === 'file') return ask(t, s, tr('Здесь нужен файл или фото, а не текст.'));
  const r = parseValue(f, f.type === 'list' && /^\d{1,2}$/.test(text.trim()) ? (f.options![Number(text) - 1]?.id ?? text) : text, known(s));
  if (!r.ok) return ask(t, s, `${tr(r.error)}.`);
  if (r.value === undefined) return ask(t, s, tr('Ответ пустой.'));
  if (refused(s, f, r.value)) return ask(t, s, tr('Здесь подходит только «Да». Если вы не согласны, нажмите «Отмена».'));
  s.data[f.id] = r.value;
  await forward(t, s);
}
/** На согласие ответили «Нет»: дальше с таким ответом идти некуда. */
const refused = (s: FormState, f: FormField, v: Json): boolean => !answered(f, v) && states(s).required.has(f.id);
export async function answerFile(t: Talk, s: FormState, file: { id: string; name: string }): Promise<void> {
  const f = field(s);
  if (f?.type !== 'file') return ask(t, s, tr('Сейчас файл не нужен.'));
  const list = (s.data[f.id] as string[] | undefined) ?? [];
  if (list.length >= MAX_FILES) return ask(t, s, tr('Больше {n} файлов приложить нельзя.', { n: MAX_FILES }));
  s.data[f.id] = [...list, file.id];
  s.names[file.id] = file.name;
  await ask(t, s);
}
/** Нужен ли сейчас файл: лишний не скачиваем. */
export const wantsFile = (s: FormState): boolean => field(s)?.type === 'file';

/** Кнопка под вопросом. done: что сделать, когда человек нажал «Отправить». */
export async function pressForm(t: Talk, data: string, done: (s: FormState) => Promise<void>): Promise<void> {
  const [, id, turn, act] = data.split(':');
  const s = await readState<FormState>(t.sql, t.bot, t.from.id);
  if (s?.kind !== 'form' || s.id !== id) return t.toast(tr('Эта форма уже закрыта.'));
  if (String(s.turn) !== turn) return t.toast(tr('На этот вопрос вы уже ответили.'));
  const f = field(s);
  if (act === 'stop') {
    await takeState(t.sql, t.bot, t.from.id);
    await t.settle(s.messageId, tr('Отменено. Ничего не отправлено.'));
    return t.toast(tr('Отменено'));
  }
  if (act === 'back') {
    const last = s.passed.pop();
    s.at = last ?? s.at;
    await t.toast();
    return ask(t, s);
  }
  if (act === 'send') {
    if (f) return t.toast(tr('Сначала ответьте на вопрос.'));
    // Разговор забираем раньше, чем отправляем: оборвись связь здесь, форма не уйдёт второй раз.
    if (!(await takeState(t.sql, t.bot, t.from.id))) return t.toast(tr('Уже отправлено.'));
    return done(s);
  }
  if (!f) return t.toast();
  if (act === 'skip' && !states(s).required.has(f.id)) {
    delete s.data[f.id];
    await t.toast();
    return forward(t, s);
  }
  if (act === 'next' && (f.type === 'file' ? !isEmpty(s.data[f.id]) || !isEmpty(s.base[f.id]) : !isEmpty(s.base[f.id]))) {
    if (f.type !== 'file') delete s.data[f.id];
    await t.toast();
    return forward(t, s);
  }
  const n = /^v(\d+)$/.exec(act)?.[1];
  if (n === undefined) return t.toast();
  if (f.type === 'list' && f.options?.[Number(n)]) s.data[f.id] = f.options[Number(n)].id;
  else if (f.type === 'bool') {
    if (refused(s, f, n === '1')) {
      await t.toast();
      return ask(t, s, tr('Здесь подходит только «Да». Если вы не согласны, нажмите «Отмена».'));
    }
    s.data[f.id] = n === '1';
  }
  else if (f.type === 'date') {
    const today = zoned(new Date(), (await loadWorkdays(t.sql)).timezone).date;
    s.data[f.id] = n === '1' ? nextDate(today) : today;
  } else return t.toast();
  await t.toast();
  await forward(t, s);
}

/** Сервер ответы не принял: возвращаем человека к первому вопросу, с которым что-то не так. */
export async function reopen(t: Talk, s: FormState, message: string, fields: Record<string, string> = {}): Promise<void> {
  const wrong = questions(s).find((f) => fields[f.id]);
  s.messageId = null;
  if (wrong) {
    s.passed = s.passed.filter((id) => id !== wrong.id);
    s.at = wrong.id;
  }
  await ask(t, s, wrong ? `${wrong.name}: ${fields[wrong.id]}` : message);
}
