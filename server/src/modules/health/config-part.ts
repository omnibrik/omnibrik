// Сервер и хранение в едином документе настройки.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { SERVER_DEFAULT, shorter, type ServerRules } from '@crm/shared/health';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { clock, limit, loadRules, portion, term } from './rules.ts';

const { keep: K, warn: W, sweep: S } = SERVER_DEFAULT;
const keep = z.object({
  trash: term('trash').default(K.trash).describe('Корзина, дней. Удалённые строки, поля и базы можно вернуть, пока срок не вышел'),
  notices: term('notices').nullable().default(K.notices).describe('Уведомления, дней. null: всегда'),
  drafts: term('drafts').nullable().default(K.drafts).describe('Черновики запуска, дней. Формы, которые начали заполнять и бросили; черновик задачи живёт, пока задача открыта. null: всегда'),
  history: term('history').nullable().default(K.history).describe('История строк, месяцев. Кто и что менял в строках баз; смена состояния сотрудников остаётся. null: всегда'),
  audit: term('audit').nullable().default(K.audit).describe('Журнал действий, месяцев. Не меньше года. null: всегда'),
  views: term('views').nullable().default(K.views).describe('Кто что открывал, месяцев. Просмотры строк и открытые секреты. null: всегда'),
  hooks: term('hooks').default(K.hooks).describe('Отправленные веб-хуки и сообщения, которые другие сервисы прислали процессам, дней'),
  copies: term('copies').default(K.copies).describe('Прежние значения, дней. Копии полей, которые изменил ИИ-агент: по ним работает откат'),
  events: term('events').default(K.events).describe('Служебные записи, дней. Выполненные события и таймеры, людям они не видны'),
  failed: term('failed').default(K.failed).describe('Неудавшиеся события и поломки программы, дней. По ним ищут причину сбоя'),
});
const warn = z.object({
  disk: limit('disk').nullable().default(W.disk).describe('Мало места на диске. Предупредить, когда свободно меньше стольких гигабайт. null: не предупреждать'),
  backup: limit('backup').nullable().default(W.backup).describe('Нет резервной копии. Предупредить, когда удачной копии нет столько часов или копия не удалась. null: не предупреждать'),
  late: limit('late').nullable().default(W.late).describe('Очередь отстаёт. Предупредить, когда события и таймеры опаздывают на столько минут. null: не предупреждать'),
  failed: limit('failed').nullable().default(W.failed).describe('Необработанные события. Предупредить, когда за сутки их набралось столько. null: не предупреждать'),
  crash: limit('crash').nullable().default(W.crash).describe('Поломки программы. Предупредить, когда за сутки она сломалась в стольких местах. null: не предупреждать'),
  repeat: limit('repeat').default(W.repeat).describe('Напоминать через, часов. Если ничего не исправили'),
  roles: z.array(z.string()).max(50).default(W.roles).describe('Кому сообщать. Адреса ролей, например roles.admin. Пусто: администраторам'),
});
const sweep = z.object({
  hours: z.object({ from: clock.describe('Начало'), to: clock.describe('Конец') }).nullable().default(S.hours).describe('Часы уборки. Когда удалять старое, по времени компании; можно через полночь. null: в любое время, понемногу'),
  portion: portion.default(S.portion).describe('Размер порции. Сколько записей удалять за раз: меньше число, незаметнее уборка'),
});
const server = z.object({
  keep: keep.prefault({}).describe('Сроки хранения. Более старое удаляется без возврата'),
  warn: warn.prefault({}).describe('Предупреждения. О чём и кому сообщать'),
  sweep: sweep.prefault({}).describe('Уборка. Когда и какими порциями удалять старое'),
});

registerConfigPart<ServerRules>({
  tables: ['settings'], key: 'server', title: mark('Сервер и хранение'), single: true, cap: 'settings', needs: ['roles'], watch: ['/settings/server'],
  about: mark('Сколько хранить корзину, уведомления, журнал и историю строк, когда убирать старое, о каких неполадках сервера и кому сообщать.'),
  schema: server as unknown as z.ZodType<ServerRules>,
  async read({ db, ref }) {
    const r = await loadRules(db);
    return { ...r, warn: { ...r.warn, roles: r.warn.roles.flatMap((id) => ref('roles', id) ?? []).sort() } };
  },
  diff({ before, after, name }) {
    const hours = (h: ServerRules['sweep']['hours']) => (h ? `${h.from}–${h.to}` : tr('в любое время'));
    const lines = [
      ...describeProps(keep.shape as never, before.keep as never, after.keep as never, name),
      ...describeProps(warn.shape as never, before.warn as never, after.warn as never, name),
      ...(same(before.sweep.hours, after.sweep.hours) ? [] : [tr('Часы уборки: {from} → {to}', { from: hours(before.sweep.hours), to: hours(after.sweep.hours) })]),
      ...describeProps(sweep.shape as never, before.sweep as never, after.sweep as never, name, ['hours']),
    ];
    return lines.length ? [{ part: 'server', path: 'server', kind: 'change', title: tr('Сервер и хранение'), lines }] : [];
  },
  async apply(ctx) {
    if (same(ctx.before, ctx.after)) return;
    if (shorter(ctx.before.keep, ctx.after.keep).length) ctx.warn('loss', tr('Записи старше новых сроков удалятся без возврата'), 'server');
    await ctx.call('PUT', '/settings/server', { ...ctx.after, warn: { ...ctx.after.warn, roles: ctx.after.warn.roles.map((r) => ctx.id(r)) } });
  },
});
