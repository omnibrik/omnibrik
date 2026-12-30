// Меню бота: кнопки и команды, которые собрал администратор, и то, что они показывают.
import { isCovered } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import { progressText, type Growth } from '@crm/shared/motivation';
import type { ReportCard, ReportResult, Cell } from '@crm/shared/report';
import { processGrant, reportVisible, type Access } from '@crm/shared/rights';
import type { TaskCard } from '@crm/shared/runtime';
import type { BotMenuItem } from '@crm/shared/telegram';
import type { Db } from '../../db.ts';
import { published } from '../engine/defs.ts';
import { crmUrl, linkable, type Bot } from './bots.ts';
import { taskLine } from './gist.ts';
import { send, type Button } from './net.ts';
import type { Acting, Talk } from './talk.ts';

const SHORT = 10;

/** Кнопка со ссылкой в CRM. Если адрес системы внутренний, Телеграм его в кнопку не возьмёт: тогда ссылка стоит в тексте. */
export const crmButton = (path: string, name = tr('Открыть в CRM')): Button[][] => (linkable() ? [[{ text: name, url: crmUrl(path) }]] : []);
export const withLink = (text: string, path: string): string => (linkable() ? text : `${text}\n${crmUrl(path)}`);

/** Пункты, которые есть у этого сотрудника: выбраны для его роли, и право на то, что за ними стоит, тоже есть. */
export async function itemsFor(db: Db, menu: BotMenuItem[], a: Access): Promise<BotMenuItem[]> {
  const out: BotMenuItem[] = [];
  for (const x of menu) {
    if (x.roleIds.length && !a.roles.some((r) => x.roleIds.includes(r.roleId))) continue;
    if (x.kind === 'report' && (!x.reportId || !reportVisible(a, x.reportId))) continue;
    if (x.kind === 'start') {
      const p = x.processId ? await published(db, x.processId) : null;
      if (!p || p.isBlock || !processGrant(a, p.id, p.kindId).start) continue;
    }
    out.push(x);
  }
  return out;
}
export const rowsOf = (items: BotMenuItem[]): string[][] => items.reduce<string[][]>((rows, x, i) => (i % 2 ? rows.at(-1)!.push(x.name) : rows.push([x.name]), rows), []);
/** Что выбрал человек: кнопку по названию или команду. */
export function chosen(items: BotMenuItem[], text: string): BotMenuItem | undefined {
  const command = /^\/([a-z0-9_]+)(?:@\w+)?$/i.exec(text.trim())?.[1]?.toLowerCase();
  return items.find((x) => (command ? x.command === command : x.name.trim().toLowerCase() === text.trim().toLowerCase()));
}
/** Подсказки, которые Телеграм показывает после косой черты. У каждого человека свои, потому что меню зависит от роли. */
export async function setCommands(t: Talk, items: BotMenuItem[]): Promise<void> {
  const commands = [{ command: 'menu', description: tr('Меню') }, ...items.filter((x) => x.command).map((x) => ({ command: x.command, description: x.name.slice(0, 256) }))];
  await send(t.sql, t.way, 'setMyCommands', { commands, scope: { type: 'chat', chat_id: t.chat } }).catch(() => {});
}

export async function showTasks(t: Talk, me: Acting): Promise<void> {
  const list = await me.call<TaskCard[]>('GET', '/tasks');
  if (!list.length) return void (await t.say(tr('Открытых задач нет.'), { keyboard: undefined }));
  const buttons: Button[][] = [];
  for (const x of list.slice(0, SHORT)) {
    const name = await taskLine(t.sql, x.id);
    if (name) buttons.push([{ text: x.late ? tr('Просрочена. {name}', { name }) : name, data: `t:o:${x.id}` }]);
  }
  const text = tr('У вас {n} {n|открытая задача|открытые задачи|открытых задач}.', { n: list.length });
  await t.say(withLink(list.length > SHORT ? `${text} ${tr('Здесь первые {n}.', { n: SHORT })}` : text, '/tasks'), { buttons: [...buttons, ...(list.length > SHORT ? crmButton('/tasks') : [])] });
}

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC' });
const cell = (c: Cell, share: boolean): string => (c.length ? c.map((a) => (a.c ? formatMoney(a.v, a.c) : `${a.v.toLocaleString(locale(), { maximumFractionDigits: 2 })}${share ? '%' : ''}`)).join(' + ') : '0');
export async function showReport(t: Talk, me: Acting, id: string): Promise<void> {
  const card = await me.call<ReportCard>('GET', `/reports/${id}`);
  const r = await me.call<ReportResult>('POST', `/data/reports/${id}/run`, {});
  const link = `/reports/${id}`;
  // Показатели и группы по личным и скрытым полям через Телеграм не проходят.
  const closed = (f: { personal?: boolean } | null) => !!f && (!!f.personal || isCovered(f as never));
  const seen = r.measures.map((m, i) => ({ ...m, i })).filter((m) => !closed(m.field));
  const lines = [card.name, ...(r.range ? [r.range.from === r.range.to ? day(r.range.from) : tr('{from} – {to}', { from: day(r.range.from), to: day(r.range.to) })] : []), ''];
  const row = (cells: Cell[]) => seen.map((m) => (seen.length > 1 ? `${m.name} ${cell(cells[m.i] ?? [], m.fn === 'share')}` : cell(cells[m.i] ?? [], m.fn === 'share'))).join(', ');
  if (!seen.length || r.groups.some((g) => closed(g.field))) lines.push(tr('В этом отчёте личные данные, поэтому он открывается только в CRM.'));
  else {
    if (r.groups.length) for (const x of r.rows.filter((x) => !x.future).slice(0, SHORT)) lines.push(`${x.label}: ${row(x.cells)}`);
    if (r.rows.length > SHORT) lines.push(tr('и ещё {n}', { n: r.rows.length - SHORT }));
    lines.push(r.groups.length ? tr('Всего: {value}', { value: row(r.total) }) : row(r.total));
  }
  await t.say(withLink(lines.join('\n'), link), { buttons: crmButton(link) });
}

export async function showGrowth(t: Talk, me: Acting, sums: boolean): Promise<void> {
  const g = await me.call<Growth>('GET', '/motivation/me');
  const lines: string[] = [];
  for (const l of g.lines) {
    lines.push(`${l.name}: ${l.grade.name}`);
    if (!l.next) continue;
    lines.push(tr('До уровня «{name}»:', { name: l.next.grade.name }));
    for (const p of l.next.items) lines.push(`${p.done ? '+' : '–'} ${p.metric === 'sum' && !sums ? tr('сумма сделок: {n}%', { n: Math.min(100, Math.floor(((p.now ?? 0) / (p.value || 1)) * 100)) }) : progressText(p, g.main)}`);
  }
  const month = new Date(`${g.month}-01T00:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const total = (list: { amount: number; currency: string | null }[]) => [...Map.groupBy(list, (x) => x.currency ?? g.main ?? '')].map(([c, x]) => formatMoney(x.reduce((n, y) => n + y.amount, 0), c || null)).join(' + ');
  const paid = g.commissions.filter((c) => !c.reversed && !c.problem);
  if (paid.length) lines.push('', sums ? tr('Комиссии, {month}: {sum}', { month, sum: total(paid) }) : tr('Комиссии, {month}: {n} {n|заявка|заявки|заявок}', { month, n: paid.length }));
  const { open } = await me.call<{ open: { amount: number; currency: string | null }[] }>('GET', '/finance/mine');
  if (open.length) lines.push(sums ? tr('Начислено и ещё не выплачено: {sum}', { sum: total(open) }) : tr('Есть начисления, которые ещё не вошли в выплату: {n}', { n: open.length }));
  await t.say(withLink(lines.length ? lines.join('\n') : tr('Уровней и начислений у вас пока нет.'), '/motivation'), { buttons: crmButton('/motivation') });
}

/** Команды, общие для всех, кто открыл бота. У сотрудников меню зависит от роли, поэтому здесь его пунктов нет: иначе их названия увидел бы любой. */
export const commonCommands = (bot: Pick<Bot, 'kind' | 'menu'>): Record<string, unknown> => ({
  commands: [{ command: bot.kind === 'client' ? 'start' : 'menu', description: tr('Меню') }, ...(bot.kind === 'client' ? bot.menu.filter((x) => x.command) : []).map((x) => ({ command: x.command, description: x.name.slice(0, 256) }))],
  scope: { type: 'all_private_chats' },
});
