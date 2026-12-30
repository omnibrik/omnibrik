// Сотрудник в Телеграме: задачи, решения, запуск процессов. Всё делают обычные маршруты CRM от его имени:
// старая кнопка, чужая задача и повторное нажатие получают тот же отказ, что и в интерфейсе.
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { NoticeKind } from '@crm/shared/notices';
import type { StartReply, TaskDetail } from '@crm/shared/runtime';
import type { BotMenuItem } from '@crm/shared/telegram';
import { ruleHint } from '../../core/choices.ts';
import { AppError } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import type { SessionUser } from '../../core/access.ts';
import type { Db } from '../../db.ts';
import { openStart } from '../engine/drafts.ts';
import { inPool, type Pool } from '../engine/tasks.ts';
import { loadTelegram } from './bots.ts';
import { keepFile } from './files.ts';
import { answerFile, answerText, pressForm, reopen, simpleForm, startForm, wantsFile, type FormState } from './form.ts';
import { decidesHere, taskText, type Case } from './gist.ts';
import { chosen, crmButton, itemsFor, rowsOf, setCommands, showGrowth, showReport, showTasks, withLink } from './menu.ts';
import type { Button, TgMessage } from './net.ts';
import { acceptLink, moveTo, openPerson } from './people.ts';
import { readState, saveState, takeState, type Acting, type Talk } from './talk.ts';

/** Бот ждёт от человека одно сообщение: почему отказ или что мешает. */
interface AskState {
  kind: 'ask';
  what: 'reject' | 'stuck';
  taskId: string;
  /** Карточка задачи: после ответа на ней появится итог. */
  card: { id: number; text: string } | null;
  messageId: number | null;
}
type State = FormState | AskState;

// ——— Карточка задачи ———

interface Ways {
  take: boolean;
  done: boolean;
  decide: boolean;
  reject: boolean;
  stuck: boolean;
  /** Почему здесь нельзя довести дело до конца. */
  why: string | null;
}
/** Что этот человек может сделать с задачей прямо здесь. */
async function waysOf(db: Db, user: SessionUser, d: TaskDetail, c: Case): Promise<Ways> {
  const none: Ways = { take: false, done: false, decide: false, reject: false, stuck: false, why: null };
  if (d.status !== 'open') return none;
  const [t] = await db<Pool[]>`select assignee_id, external, role_id, team_id from tasks where id = ${d.id}`;
  const mine = d.assigneeId === user.id;
  const free = !!t && inPool(user, t);
  if (!mine && !free) return none;
  const take = free && d.kind === 'task';
  const stuck = mine && d.kind === 'task' && !d.blocked;
  if (!(await decidesHere(db, c.def))) return { ...none, take, stuck, why: tr('Выплаты зарплаты, люди и права: такие решения принимают только в CRM') + (ruleHint(user.access, 'phoneRisky') || '.') };
  if (d.learning?.locked) return { ...none, take, why: tr('Сначала прочитайте инструкцию к этой задаче в CRM.') };
  const simple = simpleForm(d.form) && !d.calculator && !d.ai && !d.issued.length;
  const why = simple ? null : tr('Эту форму нужно заполнить в CRM.');
  return { take, stuck, done: mine && d.kind === 'task' && simple, decide: d.kind === 'approval' && simple, reject: d.kind === 'approval', why };
}
function buttonsOf(id: string, w: Ways): Button[][] {
  const row = (...list: (Button | false)[]) => list.filter((b): b is Button => !!b);
  return [
    row(w.decide && { text: tr('Подтвердить⟨решение⟩'), data: `t:y:${id}` }, w.reject && { text: tr('Отказать'), data: `t:n:${id}` }),
    row(w.take && { text: tr('Взять'), data: `t:k:${id}` }, w.done && { text: tr('Готово'), data: `t:d:${id}` }, w.stuck && { text: tr('Не получается'), data: `t:s:${id}` }),
    ...crmButton(`/tasks/${id}`),
  ].filter((r) => r.length);
}
export interface Card {
  text: string;
  buttons: Button[][];
}
/** Карточка для этого человека. null: задача ему не открыта. */
export async function taskCard(db: Db, me: Acting, id: string, kind: NoticeKind | null = null): Promise<Card | null> {
  const info = await taskText(db, id, me.user.id, kind);
  if (!info) return null;
  const d = await me.call<TaskDetail>('GET', `/tasks/${id}`).catch((e) => { if (e instanceof AppError && e.status < 500) return null; throw e; });
  if (!d) return null;
  const w = await waysOf(db, me.user, d, info.request);
  return { text: withLink([info.text, ...(w.why && (d.kind === 'approval' || !w.take) ? ['', w.why] : [])].join('\n'), `/tasks/${id}`), buttons: buttonsOf(id, w) };
}
async function showTask(t: Talk, me: Acting, id: string): Promise<void> {
  const card = await taskCard(t.sql, me, id);
  if (!card) return void (await t.say(tr('Такой задачи нет, или она вам недоступна.')));
  await t.say(card.text, { buttons: card.buttons });
}

const note = (t: Talk, me: Acting, what: string, requestId: string) => audit(t.sql, { userId: me.user.id, action: 'telegram', entity: 'request', entityId: requestId, title: what });
/** Шаг пройден: следующую задачу этой же заявки показываем сразу, как и в интерфейсе. */
async function onward(t: Talk, me: Acting, r: { taskId?: string | null }): Promise<void> {
  if (r.taskId) await showTask(t, me, r.taskId);
}

async function pressTask(t: Talk, me: Acting, act: string, id: string): Promise<void> {
  const here = t.message?.message_id;
  const d = await me.call<TaskDetail>('GET', `/tasks/${id}`);
  if (act === 'o') {
    await t.toast();
    return showTask(t, me, id);
  }
  const info = await taskText(t.sql, id, me.user.id);
  if (!info || d.status !== 'open' || !info.open) {
    await t.toast(tr('Эта задача уже закрыта.'), true);
    return t.settle(here);
  }
  if (act === 'k') {
    await me.call('POST', `/tasks/${id}/take`);
    await t.toast(tr('Задача ваша'));
    await t.settle(here, tr('Вы взяли эту задачу.'));
    return showTask(t, me, id);
  }
  const w = await waysOf(t.sql, me.user, d, info.request);
  const may = { y: w.decide, n: w.reject, d: w.done, s: w.stuck }[act];
  if (may === undefined) return t.toast();
  if (!may) return t.toast(w.why ?? (d.assigneeId && d.assigneeId !== me.user.id ? tr('Эту задачу выполняет другой сотрудник.') : act === 's' && d.blocked ? tr('Вы уже сообщили, что не получается.') : tr('Сейчас это сделать нельзя. Откройте задачу в CRM.')), true);
  if (act === 'n' || act === 's') {
    await t.toast();
    const old = await readState<State>(t.sql, t.bot, t.from.id);
    if (old) await t.settle(old.messageId);
    const messageId = await t.say(act === 'n' ? tr('Почему отказываете? Напишите причину одним сообщением, без неё отказ не принимается.') : tr('Что мешает? Напишите одним сообщением, его увидит руководитель.'), { buttons: [[{ text: tr('Отмена'), data: `a:stop:${id}` }]] });
    const state: AskState = { kind: 'ask', what: act === 'n' ? 'reject' : 'stuck', taskId: id, card: here ? { id: here, text: t.message?.text ?? '' } : null, messageId };
    return void (await saveState(t.sql, t.bot, t.from.id, state));
  }
  const approve = act === 'y';
  if (d.form.length) {
    await t.toast();
    const base: RowData = { ...Object.fromEntries(d.context.map((x) => [x.field.id, x.value])), ...d.values };
    return startForm(t, { goal: { do: approve ? 'approve' : 'complete', taskId: id }, title: info.text.split('\n')[0], form: d.form, base, shown: (await loadTelegram(t.sql)).details.includes(info.request.processId) });
  }
  const r = approve ? await me.call('POST', `/tasks/${id}/decide`, { ok: true, comment: '', data: {} }) : await me.call('POST', `/tasks/${id}/complete`, { data: {} });
  await note(t, me, approve ? tr('Подтверждение, заявка № {no}', { no: String(info.request.no) }) : tr('Задача выполнена, заявка № {no}', { no: String(info.request.no) }), r.requestId);
  await t.toast(approve ? tr('Подтверждено') : tr('Выполнено'));
  await t.settle(here, approve ? tr('Вы подтвердили.') : tr('Вы выполнили эту задачу.'));
  await onward(t, me, r);
}

/** Причина отказа или жалоба «не получается». */
async function answerAsk(t: Talk, me: Acting, s: AskState, text: string): Promise<void> {
  if (!text) return void (await t.say(s.what === 'reject' ? tr('Нужна причина словами. Напишите её одним сообщением.') : tr('Напишите словами, что мешает.')));
  if (!(await takeState(t.sql, t.bot, t.from.id))) return;
  await t.settle(s.messageId);
  if (s.what === 'stuck') {
    await me.call('POST', `/tasks/${s.taskId}/stuck`, { note: text.slice(0, 2000), pass: false });
    return void (await t.say(tr('Передали. Задача осталась за вами, руководитель увидит, что мешает.')));
  }
  const r = await me.call('POST', `/tasks/${s.taskId}/decide`, { ok: false, comment: text, data: {} });
  await note(t, me, tr('Отказ'), r.requestId);
  if (s.card) await t.settle(s.card.id, tr('Вы отказали.'), s.card.text);
  await t.say(tr('Отказ принят.'));
  await onward(t, me, r);
}

/** Человек проверил ответы и отправил форму. */
async function submit(t: Talk, me: Acting, s: FormState): Promise<void> {
  const { goal } = s;
  try {
    if (goal.do === 'start') {
      const r = await me.call<StartReply>('POST', `/processes/${goal.processId}/start`, { data: s.data });
      await note(t, me, tr('Запуск, заявка № {no}', { no: String(r.no) }), r.requestId);
      await t.settle(s.messageId);
      await t.say(withLink(tr('Заявка № {no} создана.', { no: String(r.no) }), `/requests/${r.requestId}`), { buttons: crmButton(`/requests/${r.requestId}`) });
      return onward(t, me, r);
    }
    if (goal.do === 'client') return;
    const approve = goal.do === 'approve';
    const info = await taskText(t.sql, goal.taskId, me.user.id);
    // Пока человек отвечал, процесс могли поменять, а решение здесь закрыть.
    const w = info && (await waysOf(t.sql, me.user, await me.call<TaskDetail>('GET', `/tasks/${goal.taskId}`), info.request));
    if (info?.open && !(approve ? w?.decide : w?.done)) throw new AppError(409, 'closed', w?.why ?? tr('Сейчас это сделать нельзя. Откройте задачу в CRM.'));
    const r = approve ? await me.call('POST', `/tasks/${goal.taskId}/decide`, { ok: true, comment: '', data: s.data }) : await me.call('POST', `/tasks/${goal.taskId}/complete`, { data: s.data });
    await note(t, me, approve ? tr('Подтверждение') : tr('Задача выполнена'), r.requestId);
    await t.settle(s.messageId, approve ? tr('Вы подтвердили.') : tr('Отправлено, задача выполнена.'));
    await onward(t, me, r);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    // Чужая, закрытая или отменённая задача: исправлять в форме нечего.
    if ([403, 404, 409].includes(e.status)) {
      await t.settle(s.messageId);
      return void (await t.say(e.message));
    }
    await reopen(t, s, e.message, e.fields);
  }
}

// ——— Меню ———

async function start(t: Talk, me: Acting, processId: string): Promise<void> {
  const p = await openStart(t.sql, me.user, processId);
  const link = `/requests?process=${p.id}`;
  if (!(await decidesHere(t.sql, p.def))) return void (await t.say(withLink(tr('Процесс «{name}» касается людей, прав или зарплаты, поэтому его запускают только в CRM.', { name: p.name }), link), { buttons: crmButton(link) }));
  if (!simpleForm(p.def.form)) return void (await t.say(withLink(tr('Форму «{name}» нужно заполнить в CRM.', { name: p.name }), link), { buttons: crmButton(link) }));
  const base = Object.fromEntries(p.def.form.flatMap((f) => (f.default && 'value' in f.default ? [[f.id, f.default.value]] : [])));
  await startForm(t, { goal: { do: 'start', processId }, title: p.name, form: p.def.form, base, shown: true });
}
async function run(t: Talk, me: Acting, x: BotMenuItem): Promise<void> {
  if (x.kind === 'start') return start(t, me, x.processId!);
  if (x.kind === 'tasks') return showTasks(t, me);
  if (x.kind === 'growth') return showGrowth(t, me, x.sums);
  if (x.kind === 'report') return showReport(t, me, x.reportId!);
  await t.say(x.text || x.name);
}
async function menu(t: Talk, me: Acting, text: string): Promise<void> {
  const items = await itemsFor(t.sql, t.bot.menu, me.user.access);
  await setCommands(t, items);
  await t.say(items.length ? text : `${text}\n${tr('Кнопок в меню пока нет, их добавляет администратор.')}`, { keyboard: rowsOf(items) });
}

// ——— Вход ———

const CLOSED = () => tr('Вход в CRM для вас закрыт, поэтому здесь ничего сделать нельзя. Обратитесь к администратору.');
const STRANGER = () => tr('Этот бот для сотрудников. Чтобы им пользоваться, откройте CRM: личный кабинет, «Уведомления», «Подключить Телеграм».');

export async function staffMessage(t: Talk, m: TgMessage): Promise<void> {
  const text = (m.text ?? m.caption ?? '').trim();
  const [, code] = /^\/start(?:@\w+)?\s+(\S+)$/.exec(text) ?? [];
  if (code) {
    const r = await acceptLink(t.app, t.bot, code, t.from);
    if (!r.ok) return void (await t.say(r.text));
    const me = (await openPerson(t.app, t.bot, t.from.id))?.who;
    return me ? menu(t, me, r.text) : undefined;
  }
  const found = await openPerson(t.app, t.bot, t.from.id);
  if (!found) return void (await t.say(STRANGER()));
  if (!found.who) return void (await t.say(CLOSED(), { keyboard: [] }));
  const me = found.who;
  const moved = await moveTo(t.sql, found.person, t.bot);
  if (/^\/(start|menu)(@\w+)?$/.test(text)) return menu(t, me, moved ? tr('Теперь уведомления приходят сюда.') : tr('Выберите, что нужно.'));
  const state = await readState<State>(t.sql, t.bot, t.from.id);
  if (/^\/cancel(@\w+)?$/.test(text)) {
    if (state && (await takeState(t.sql, t.bot, t.from.id))) await t.settle(state.messageId);
    return void (await t.say(state ? tr('Отменено. Ничего не отправлено.') : tr('Отменять нечего.')));
  }
  const item = chosen(await itemsFor(t.sql, t.bot.menu, me.user.access), text);
  if (item) return run(t, me, item);
  if (state?.kind === 'ask') return answerAsk(t, me, state, m.text?.trim() ?? '');
  if (state?.kind === 'form') {
    if (!m.document && !m.photo && !m.video && !m.audio && !m.voice) return answerText(t, state, m.contact?.phone_number ?? text);
    if (!wantsFile(state)) return answerText(t, state, text);
    const file = await keepFile(t.sql, t.bot, m, me.user.id);
    return 'problem' in file ? void (await t.say(file.problem)) : answerFile(t, state, file);
  }
  await menu(t, me, tr('Не понял. Выберите кнопку внизу.'));
}

export async function staffPress(t: Talk, data: string): Promise<void> {
  const found = await openPerson(t.app, t.bot, t.from.id);
  if (!found) return t.toast(STRANGER(), true);
  // Уволен или заблокирован: кнопка под старым сообщением больше ничего не значит.
  if (!found.who) {
    await t.toast(CLOSED(), true);
    return t.settle(t.message?.message_id);
  }
  const me = found.who;
  const [what, act, id] = data.split(':');
  try {
    if (what === 't' && /^[0-9a-f-]{36}$/.test(id ?? '')) return await pressTask(t, me, act, id);
    if (what === 'f') return await pressForm(t, data, (s) => submit(t, me, s));
    if (what === 'a') {
      const state = await readState<State>(t.sql, t.bot, t.from.id);
      if (state?.kind === 'ask' && state.taskId === id) await takeState(t.sql, t.bot, t.from.id);
      await t.toast(tr('Отменено'));
      return await t.settle(t.message?.message_id, tr('Отменено.'));
    }
    await t.toast(tr('Эта кнопка больше не действует.'));
  } catch (e) {
    if (!(e instanceof AppError) || e.status >= 500) throw e;
    await t.toast(e.message, true);
    // Задача закрыта, отдана другому или больше не видна: второй раз нажимать незачем.
    if ([403, 404, 409].includes(e.status)) await t.settle(t.message?.message_id);
  }
}
