// Настройка раздела «Компания» в едином документе. Объявления и переписка это жизнь людей, в документе их нет.
import { z } from 'zod';
import { CONTACT_MODES, FIRST_CONTACTS, type ContactMode } from '@crm/shared/company';
import { same } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { bad } from '../../core/errors.ts';
import { registerBlock } from '../views/blocks.ts';
import type { NewsBlock } from '@crm/shared/section';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { chosenCompany, companyBody, loadCompany, staffBase } from './settings.ts';

registerBlock<NewsBlock>({ kind: 'news', about: mark('Объявления компании: каждый видит адресованные ему'), schema: { limit: z.number().int().min(1).max(10).default(3).describe('Сколько показать') }, sight: async (_db, _user, b) => b });

const MODES = Object.keys(CONTACT_MODES) as [ContactMode, ...ContactMode[]];
const first = (key: string): ContactMode => FIRST_CONTACTS[key] ?? 'off';
/** Кнопки «Сделать поручение» нет совсем. null значит «как по умолчанию». */
const NO_TASK = 'none';
/** null возвращает значение по умолчанию: так записан откат того, чего раньше не выбирали. */
const contacts = z.record(z.string().regex(/^[a-z][a-z0-9_]*$/, 'Ключ поля базы «Сотрудники»'), z.enum(MODES).nullable())
  .transform((x) => Object.fromEntries(Object.entries(x).filter(([, m]) => m !== null)) as Record<string, ContactMode>);
const company = z.object({
  contacts: contacts.default({}).describe(later(() => tr('Контакты в «Кто есть кто». Ключ это поле базы bases.staff. all: видно всем, own: решает сам человек, off: скрыто. Здесь только то, что выбрал администратор: чего нет или null, то по умолчанию ({list}, остальные off)', { list: Object.entries(FIRST_CONTACTS).map(([k, m]) => `${k} ${m}`).join(', ') }))),
  birthdays: z.boolean().default(true).describe('Дни рождения. Без года; каждый может скрыть свой'),
  common: z.boolean().default(true).describe('Чат всей компании'),
  keepMonths: z.number().int().min(1).max(120).nullable().default(null).describe('Сколько месяцев хранить сообщения в чатах. null: всегда. Более старые удаляются без возврата'),
  taskProcess: z.string().nullable().default(null).describe(later(() => tr('Процесс для кнопки «Сделать поручение» в чате. Адрес, например processes.assignment; none: кнопки нет; null: по умолчанию, то есть processes.assignment, если он есть', { NO_TASK }))),
});
type Doc = z.output<typeof company>;

registerConfigPart<Doc>({
  tables: ['settings'], key: 'company', title: mark('Жизнь компании'), single: true, cap: 'settings', needs: ['bases', 'processes'], watch: ['/settings/company'],
  about: mark('Что коллеги видят друг о друге, чат всей компании и срок хранения переписки. Сами сообщения и объявления не выгружаются.'),
  schema: company as unknown as z.ZodType<Doc>,
  async read({ db, names, ref }) {
    const [s, own, staff] = [await loadCompany(db), await chosenCompany(db), await staffBase(db)];
    const key = (id: string) => (staff ? names.key(`bases/${staff.id}/fields`, id) : null);
    // Значения по умолчанию не выгружаем: они появляются вместе с базой «Сотрудники», и чужой шаблон менял бы и этот раздел.
    const live = Object.entries(own.contacts ?? {}).filter(([id]) => staff?.fields.some((f) => f.id === id)).flatMap(([id, m]) => { const k = key(id); return k ? [[k, m] as const] : []; });
    return { contacts: Object.fromEntries(live.sort(([a], [b]) => (a < b ? -1 : 1))), birthdays: s.birthdays, common: s.common, keepMonths: s.keepMonths, taskProcess: own.taskProcessId === undefined ? null : (ref('processes', own.taskProcessId) ?? NO_TASK) };
  },
  diff({ before, after, name }) {
    const lines = describeProps(company.shape as never, before as never, after as never, name, ['contacts', 'taskProcess']);
    const task = (x: string | null) => (x === null ? tr('по умолчанию') : x === NO_TASK ? tr('кнопки нет') : name(x));
    if (before.taskProcess !== after.taskProcess) lines.push(tr('Процесс для кнопки «Сделать поручение»: {taskProcess} → {taskProcess2}', { taskProcess: task(before.taskProcess), taskProcess2: task(after.taskProcess) }));
    for (const k of new Set([...Object.keys(before.contacts), ...Object.keys(after.contacts)])) {
      const [a, b] = [before.contacts[k] ?? first(k), after.contacts[k] ?? first(k)];
      if (a !== b) lines.push(`${name(`bases.staff.fields.${k}`)}: ${CONTACT_MODES[a].toLowerCase()} → ${CONTACT_MODES[b].toLowerCase()}`);
    }
    return lines.length ? [{ part: 'company', path: 'company', kind: 'change', title: tr('Жизнь компании'), lines }] : [];
  },
  async apply(ctx) {
    if (same(ctx.before, ctx.after)) return;
    const { taskProcess, contacts, ...rest } = ctx.after;
    const staff = await staffBase(ctx.tx);
    const id = (key: string) => {
      const found = staff && ctx.names.byKey(`bases/${staff.id}/fields`, key);
      if (!found) throw bad(tr('Жизнь компании: в базе «Сотрудники» нет поля «{name}»', { name: key }));
      return found.id;
    };
    if (rest.keepMonths && rest.keepMonths !== ctx.before.keepMonths) ctx.warn('loss', tr('Сообщения в чатах старше {keepMonths} мес. удалятся без возврата', { keepMonths: rest.keepMonths }), 'company');
    const taskProcessId = taskProcess === null ? undefined : taskProcess === NO_TASK ? null : ctx.id(taskProcess);
    await ctx.call('PUT', '/settings/company', { ...rest, contacts: Object.fromEntries(Object.entries(contacts).map(([k, m]) => [id(k), m])), taskProcessId } satisfies z.input<typeof companyBody>);
  },
});
