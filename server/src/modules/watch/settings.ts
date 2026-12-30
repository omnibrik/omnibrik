// Общие настройки «Присмотра»: правила для всех процессов, кому что видно и что можно сделать с чужой заявкой.
import { z } from 'zod';
import { later, mark, tr } from '@crm/shared/i18n';
import { ACTS, BOSSES, CAUSES, HOURS_MAX, settingsOf, TELLS, WATCH_SETTINGS, type Act, type Boss, type Cause, type Tell, type WatchSettings } from '@crm/shared/watch';
import type { Db } from '../../db.ts';

const D = WATCH_SETTINGS;
const keys = <K extends string>(x: Record<K, unknown>) => Object.keys(x) as [K, ...K[]];
const list = (x: Record<string, string>) => Object.entries(x).map(([k, name]) => `${k}: ${lower(tr(name))}`).join(', ');
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);
const once = <T>(x: T[]) => [...new Set(x)];
const int = (min: number, max: number) => z.number('Нужно число').int('Целое число').min(min, later(() => tr('Не меньше {n}', { n: min }))).max(max, later(() => tr('Не больше {n}', { n: max })));

/** Правила одного процесса и общие. Описания читает и ИИ-агент. */
export const ruleShape = {
  hours: int(1, HOURS_MAX).nullable().describe('Порог в часах. Заявка застряла, если стоит на шаге дольше стольких рабочих часов; null: сравнивать с обычным временем шага'),
  times: int(1, 50).describe('Во сколько раз дольше обычного. Действует, когда порог в часах не задан'),
  returns: int(0, 50).describe('Возвраты. Тревожить, когда заявку вернули на доработку больше стольких раз'),
  about: z.array(z.enum(keys<Cause>(CAUSES))).transform(once).describe(later(() => tr('О чём писать. {list}. На экране «Присмотр» видно всё', { list: list(CAUSES) }))),
  to: z.array(z.enum(keys<Boss>(BOSSES))).transform(once).describe('Кому писать. owners: ответственным за процесс, lead: руководителю команды, чья заявка'),
  tell: z.enum(keys<Tell>(TELLS)).describe('Когда писать. now: сразу, daily: одной сводкой в рабочий день, never: не писать, только показывать. О «Не получается» при now и daily сообщается сразу'),
};
const acts = z.array(z.enum(keys<Act>(ACTS))).transform(once);
export const settingsSchema = z.object({
  // describe после default: иначе описание остаётся внутри и в сравнение не попадает.
  rules: z.object({
    hours: ruleShape.hours.default(D.rules.hours).describe(ruleShape.hours.description!), times: ruleShape.times.default(D.rules.times).describe(ruleShape.times.description!), returns: ruleShape.returns.default(D.rules.returns).describe(ruleShape.returns.description!),
    about: ruleShape.about.default(D.rules.about).describe(ruleShape.about.description!), to: ruleShape.to.default(D.rules.to).describe(ruleShape.to.description!), tell: ruleShape.tell.default(D.rules.tell).describe(ruleShape.tell.description!),
  }).default(D.rules).describe('Общие правила. Действуют у процессов, у которых нет своих в разделе watch'),
  floor: int(1, 200).nullable().default(D.floor).describe('Не раньше стольких рабочих часов. Даже если шаг обычно занимает минуты; null: рабочий день'),
  unknown: int(1, 60).default(D.unknown).describe('Рабочих дней до тревоги, пока обычное время шага неизвестно'),
  usualFrom: int(1, 200).default(D.usualFrom).describe('Обычное время известно, когда шаг прошли столько раз'),
  steps: z.object({
    days: int(1, 30).default(D.steps.days).describe('За сколько дней смотреть'), from: int(3, 1000).default(D.steps.from).describe('Меньше стольких заявок вывода не делать'),
    share: int(1, 100).default(D.steps.share).describe('Плохих заявок не меньше, процентов'), times: z.number().min(1, 'Не меньше 1').max(20, 'Не больше 20').default(D.steps.times).describe('Во сколько раз больше обычного'),
  }).default(D.steps).describe('Когда плох сам шаг. Доля возвратов, ошибок или просрочек среди заявок, которые прошли шаг'),
  digestAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время, например 09:30').nullable().default(D.digestAt).describe('Время сводки. По часам компании, например 09:30; null: в начале рабочего дня'),
  pause: int(1, 1440).default(D.pause).describe('Об одном процессе писать не чаще, чем раз в столько минут'),
  remind: int(1, 10080).default(D.remind).describe('Об одной задаче напоминать не чаще, чем раз в столько минут'),
  keep: int(1, 120).nullable().default(D.keep).describe('Сколько месяцев хранить закрытые случаи. null: пока есть заявка. Более старые удаляются без возврата'),
  people: z.enum(['both', 'lead', 'own', 'none']).default(D.people).describe('Кому открыта вкладка «Люди». lead: руководителям свои команды, own: тем, кто следит за процессом, люди этого процесса, both: и тем и другим, none: только администратору'),
  shows: z.object({ last: z.boolean().default(D.shows.last).describe('Когда человек последний раз что-то делал'), done: z.boolean().default(D.shows.done).describe('Сколько задач закрыл за день и за неделю') }).default(D.shows).describe('Что видно о человеке, кроме его задач'),
  drafts: z.enum(['none', 'time', 'text']).default(D.drafts).describe('Чужие черновики. none: не видно, что черновик есть, time: видно, что он есть и когда менялся, text: можно прочитать; исполнителю об этом написано в самой задаче'),
  acts: z.object({
    lead: acts.default(D.acts.lead).describe('Руководитель команды'), own: acts.default(D.acts.own).describe('Ответственный за процесс'), watch: acts.default(D.acts.watch).describe('Тот, кому роль открывает чужие заявки процесса'),
  }).default(D.acts).describe(later(() => tr('Что можно сделать с чужой заявкой. {list}. Кто правит процесс, может всё. Под несколько строк сразу: действует самое широкое', { list: list(ACTS) }))),
});

/** draftsSince: с какого времени черновики можно читать. Набранное раньше остаётся закрытым: тогда исполнителю об этом не говорили. */
type Saved = Partial<WatchSettings> & { draftsSince?: string };
export async function loadSettings(db: Db): Promise<WatchSettings & { draftsSince: Date | null }> {
  const [s] = await db<{ value: Saved }[]>`select value from settings where key = 'watch'`;
  const { draftsSince, ...rest } = s?.value ?? {};
  const settings = settingsOf(rest);
  return { ...settings, draftsSince: settings.drafts === 'text' && draftsSince ? new Date(draftsSince) : null };
}
/** Настройка без служебного: для экрана и документа. */
export const plain = ({ draftsSince: _, ...s }: Awaited<ReturnType<typeof loadSettings>>): WatchSettings => s;

export const TITLE = mark('Присмотр: общие правила');
