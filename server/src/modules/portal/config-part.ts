// Кабинет клиента, форма и чат на сайте в документе настройки. Кто из клиентов приглашён и кто входил, это данные людей, их здесь нет.
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { ASK_CONTACT, emptyPortal, FIRM_TALK, GOODS, LETTERS, newPortalProcess, PORTAL_WAYS, SHOWS, STAFF_MAY, STAFF_NAMES, STATE_IDS, STATE_WORDS, WAY_IDS, type PortalSettings } from '@crm/shared/portal';
import { bad } from '../../core/errors.ts';
import { describeProps, withFields } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext, type ReadContext } from '../config/registry.ts';
import { count, loadPortal, one } from './settings.ts';

const D = emptyPortal();
const P = newPortalProcess('');
const key = z.string().max(80).nullable().default(null);
const words = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}: ${tr(v).toLowerCase()}`).join(', ');
const show = one(SHOWS).default('same').describe(later(() => tr('Как показать. {list}', { list: words(SHOWS) })));
const process = z.object({
  process: z.string().describe('Процесс. Адрес, например processes.zayavka. Процесс должен быть опубликован'),
  name: z.string().trim().max(120).default('').describe('Название для клиента. Пусто: как у сотрудников'),
  about: z.string().trim().max(500).default('').describe('Пояснение. Одна фраза под названием'),
  start: z.boolean().default(false).describe('Создаёт сам. Клиент начинает такую заявку из кабинета; процесс должен запускаться кнопкой, по ссылке или со строки базы клиентов'),
  by: key.describe('Поле с клиентом. id поля процесса типа link на базу клиентов: по нему клиент видит и заявки, которые создали сотрудники'),
  cancel: z.boolean().default(false).describe('Отменяет сам. Клиент может отменить открытую заявку'),
  cancelSteps: z.array(z.string().max(60)).max(200).default([]).describe('Где можно отменить. id шагов; пусто: пока заявка открыта'),
  closedDays: count(0, 3650).nullable().default(P.closedDays).describe('Сколько дней видна закрытая заявка. null: всегда, 0: сразу пропадает'),
  talk: z.boolean().default(false).describe('Переписка в заявке'),
  fields: z.array(z.object({ id: z.string().max(60).describe('id поля процесса'), name: z.string().trim().max(80).default('').describe('Подпись для клиента. Пусто: как у сотрудников'), show })).max(100).default([]).describe('Видимые поля. Остальные клиент не видит'),
  stateWords: one(STATE_WORDS).default(P.stateWords).describe(later(() => tr('Чем показать состояние. {list}', { list: words(STATE_WORDS) }))),
  states: z.array(z.object({ id: z.string().max(60).describe('id шага или общее состояние'), name: z.string().trim().max(80).describe('Что читает клиент') })).max(200).default([]).describe(later(() => tr('Состояния. Что клиент видит вместо названия шага. Общие: {list}. У шага без своих слов стоит @active', { list: words(STATE_IDS) }))),
  reason: z.boolean().default(P.reason).describe('Причина закрытия. Клиент читает, почему заявку закрыли без результата или отменили, словами сотрудника'),
  goods: one(GOODS).default(P.goods).describe(later(() => tr('Когда открывается купленное. {list}', { list: words(GOODS) }))),
  answers: z.array(z.string().max(60)).max(100).default([]).describe('Шаги клиента. id шагов с внешним исполнителем, на которые отвечает клиент в кабинете. Здесь же он открывает купленное из reveal'),
});
const site = z.object({
  chat: z.boolean().default(false).describe('Чат на сайте. Диалоги попадают во «Входящие», канал site'),
  sites: z.array(z.string().max(300)).max(50).default([]).describe('Разрешённые сайты. Например https://example.com или https://*.example.com; на остальных чат и формы не откроются'),
  forms: z.array(z.string()).max(200).default([]).describe('Формы на сайте. Адреса процессов с запуском по ссылке'),
  title: z.string().trim().max(80).default('').describe('Заголовок чата. Пусто: название компании'),
  hello: z.string().trim().max(2000).default('').describe('Приветствие чата'),
  contact: one(ASK_CONTACT).default(D.site.contact).describe(later(() => tr('Когда чат спрашивает телефон или почту. {list}', { list: words(ASK_CONTACT) }))),
  files: z.boolean().default(D.site.files).describe('Файлы в чате. Посетитель может приложить файл'),
  days: count(1, 3650).default(D.site.days).describe('Сколько дней без посещений виден прежний разговор'),
  visitors: count(1, 1000).default(D.site.visitors).describe('Новых посетителей с одного адреса в час. Защита от спама'),
  messages: count(1, 10_000).default(D.site.messages).describe('Сообщений одного посетителя в день. Защита от спама'),
});
const shape = z.object({
  on: z.boolean().default(false).describe('Кабинет включён. Пока выключен, его адреса не отвечают'),
  base: z.string().nullable().default(null).describe('База клиентов. Адрес, например bases.clients. Клиент это её строка'),
  email: key.describe('Поле с почтой. Ключ поля базы клиентов: по нему узнают клиента'),
  phone: key.describe('Поле с телефоном. Ключ поля базы клиентов'),
  ways: z.array(z.enum(WAY_IDS)).default(D.ways).describe(later(() => tr('Как входит. {list}. Способ, который не настроен, клиенту не показывается', { list: words(PORTAL_WAYS) }))),
  signup: z.enum(['open', 'invite']).default('invite').describe('Кто входит. invite: только приглашённые; open: незнакомый человек сам регистрируется, и в базе появляется его строка'),
  signupTeam: z.string().nullable().default(null).describe('Команда нового клиента. Адрес, например teams.prodazhi: ей достаётся строка того, кто зарегистрировался сам'),
  sessionDays: count(1, 365).default(D.sessionDays).describe('Сколько дней без посещений клиент остаётся в кабинете'),
  firm: key.describe('Поле фирмы. Ключ поля базы клиентов: у кого оно одинаковое, те видят заявки и документы друг друга. null: каждый видит только своё'),
  firmLead: key.describe('Старший в фирме. Ключ поля «Да или нет»: заявки коллег видит только тот, у кого стоит «Да». null: видят все'),
  firmSees: z.object({
    act: z.boolean().default(D.firm.act).describe('Отвечает на шаги и отменяет'), documents: z.boolean().default(D.firm.documents).describe('Видит документы'), goods: z.boolean().default(D.firm.goods).describe('Открывает купленное'), talk: one(FIRM_TALK).default(D.firm.talk).describe(later(() => tr('Переписка. {list}', { list: words(FIRM_TALK) }))),
  }).default(D.firm).describe('Что открыто в заявке коллеги по фирме, кроме её полей и состояния'),
  title: z.string().trim().max(80).default('').describe('Название кабинета. Пусто: название компании'),
  hello: z.string().trim().max(2000).default('').describe('Приветствие'),
  staff: one(STAFF_NAMES).default('hidden').describe('Как назвать сотрудников. name: имя, role: роль, hidden: одна подпись на всех'),
  staffLabel: z.string().trim().max(60).default('').describe('Общая подпись. Пусто: «Поддержка»'),
  processes: z.array(process).max(100).default([]).describe('Заявки. Порядок это порядок в кабинете. Заявок других процессов клиент не видит'),
  numbers: z.boolean().default(D.numbers).describe('Номер заявки виден. По нему клиент может понять, сколько заявок у компании'),
  papers: z.array(z.string()).max(200).default([]).describe('Документы. Адреса шаблонов, по которым клиент видит готовые документы'),
  word: z.boolean().default(D.word).describe('Отдавать и файл Word. Документ, у которого есть только Word, виден всегда'),
  profile: z.array(z.object({ field: z.string().max(80).describe('Ключ поля базы клиентов'), name: z.string().trim().max(80).default('').describe('Подпись. Пусто: как в базе'), show, edit: z.boolean().default(false).describe('Клиент меняет сам. Поля входа и фирмы менять нельзя') })).max(100).default([]).describe('Карточка клиента. Что он видит о себе'),
  talk: z.boolean().default(true).describe('Общая переписка. Не про отдельную заявку'),
  files: z.boolean().default(D.files).describe('Файлы в переписке. Клиент может приложить файл'),
  letters: z.object({ reply: one(LETTERS).default(D.letters.reply).describe(later(() => tr('О новом ответе. {list}', { list: words(LETTERS) }))), ask: z.boolean().default(D.letters.ask).describe('Когда заявка ждёт ответа клиента'), minutes: count(0, 1440).default(D.letters.minutes).describe('Не чаще одного письма об ответах за столько минут') }).default(D.letters).describe('Письма клиенту. Уходят, когда его нет в кабинете'),
  openBy: one(STAFF_MAY).default(D.openBy).describe(later(() => tr('Кто открывает и закрывает клиенту доступ. {list}', { list: words(STAFF_MAY) }))),
  lookBy: one(STAFF_MAY).default(D.lookBy).describe(later(() => tr('Кто смотрит кабинет глазами клиента. {list}', { list: words(STAFF_MAY) }))),
  lookMinutes: count(5, 480).default(D.lookMinutes).describe('Сколько минут открыт просмотр глазами клиента'),
  site: site.default(site.parse({})).describe('Форма и чат на сайте'),
});
type Doc = z.output<typeof shape>;

/** id полей базы клиентов ↔ ключи. */
const keyOf = (ctx: ReadContext, baseId: string | null) => (id: string | null) => (baseId && id ? ctx.names.key(`bases/${baseId}/fields`, id) : null);
const idOf = (ctx: ApplyContext<Doc>, baseId: string | null) => (k: string | null): string | null => {
  if (!k) return null;
  const f = baseId ? ctx.names.byKey(`bases/${baseId}/fields`, k) : null;
  if (!f || f.archived) throw bad(tr('Кабинет клиента: в базе клиентов нет поля «{name}»', { name: k }));
  return f.id;
};

registerConfigPart<Doc>({
  tables: ['settings'], key: 'portal', title: mark('Кабинет клиента и сайт'), single: true, cap: 'settings', needs: ['bases', 'processes', 'papers', 'teams'], watch: ['/settings/portal'],
  about: mark('Кабинет, в который клиент входит по коду: его заявки, документы, переписка и запись на время. Здесь же форма и чат для сайта компании. Клиенту видно только то, что перечислено; приглашённые клиенты в документ не входят.'),
  schema: shape as unknown as z.ZodType<Doc>,
  async read(ctx) {
    const s = await loadPortal(ctx.db);
    const field = keyOf(ctx, s.baseId);
    const base = ctx.ref('bases', s.baseId);
    return {
      on: s.on, base, email: base && field(s.emailField), phone: base && field(s.phoneField), ways: s.ways, signup: s.signup, firm: base && field(s.firmField), title: s.title, hello: s.hello, staff: s.staff, staffLabel: s.staffLabel,
      signupTeam: ctx.ref('teams', s.signupTeam), sessionDays: s.sessionDays, firmLead: base && field(s.firmLead), firmSees: s.firm, numbers: s.numbers, word: s.word, files: s.files, letters: s.letters, openBy: s.openBy, lookBy: s.lookBy, lookMinutes: s.lookMinutes,
      processes: s.processes.flatMap(({ id, ...p }) => { const at = ctx.ref('processes', id); return at ? [{ process: at, ...p }] : []; }), papers: s.papers.flatMap((id) => ctx.ref('papers', id) ?? []),
      profile: s.profile.flatMap(({ id, ...x }) => { const k = field(id); return k ? [{ field: k, ...x }] : []; }), talk: s.talk, site: { ...s.site, forms: s.site.forms.flatMap((id) => ctx.ref('processes', id) ?? []) },
    };
  },
  diff({ before, after, name }) {
    const open = (x: Doc) => withFields(x, ['email', 'phone', 'firm', 'firmLead']);
    const lines = describeProps(shape.shape, open(before), open(after), name, ['site', 'processes']);
    const list = (d: Doc) => new Map(d.processes.map((p) => [p.process, p]));
    const [a, b] = [list(before), list(after)];
    for (const [k, p] of b) {
      const old = a.get(k);
      if (!old) lines.push(tr('Клиенту откроются заявки процесса {name}', { name: name(k) }));
      else for (const line of describeProps(process.shape, old, p, name)) lines.push(`${name(k)}. ${line}`);
    }
    for (const k of a.keys()) if (!b.has(k)) lines.push(tr('Клиент перестанет видеть заявки процесса {name}', { name: name(k) }));
    if (!lines.length && !same(before.processes, after.processes)) lines.push(tr('Меняется порядок процессов'));
    for (const line of describeProps(site.shape, before.site, after.site, name)) lines.push(tr('На сайте. {text}', { text: line }));
    return lines.length ? [{ part: 'portal', path: 'portal', kind: 'change', title: tr('Кабинет клиента и сайт'), lines }] : [];
  },
  async apply() {
    // Процессы публикуются во втором проходе, а кабинету нужны уже опубликованные.
  },
  async finish(ctx) {
    if (same(ctx.before, ctx.after)) return;
    const s = ctx.after;
    const baseId = ctx.id(s.base);
    const field = idOf(ctx, baseId);
    await ctx.call('PUT', '/settings/portal', {
      on: s.on, baseId, emailField: field(s.email), phoneField: field(s.phone), ways: s.ways, signup: s.signup, firmField: field(s.firm), title: s.title, hello: s.hello, staff: s.staff, staffLabel: s.staffLabel,
      signupTeam: ctx.id(s.signupTeam), sessionDays: s.sessionDays, firmLead: field(s.firmLead), firm: s.firmSees, numbers: s.numbers, word: s.word, files: s.files, letters: s.letters, openBy: s.openBy, lookBy: s.lookBy, lookMinutes: s.lookMinutes,
      processes: s.processes.map(({ process: at, ...p }) => ({ id: ctx.id(at), ...p })), papers: s.papers.map((at) => ctx.id(at)), profile: s.profile.map(({ field: k, ...x }) => ({ id: field(k)!, ...x })), talk: s.talk, site: { ...s.site, forms: s.site.forms.map((at) => ctx.id(at)) },
    } satisfies PortalSettings);
    if (s.on && !ctx.before.on) ctx.warn('note', tr('Кабинет откроется сразу. Проверьте, что в списке видимых полей нет ничего внутреннего, и посмотрите на него глазами клиента'), 'portal');
  },
});
