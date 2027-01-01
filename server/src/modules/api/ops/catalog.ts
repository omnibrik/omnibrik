// Каталог процессов для программ и агента: список, карточка с вопросами и готовым документом, создание черновика.
import { z } from 'zod';
import { BUSINESS_GROUPS, FRESH, LATER, OPENS, PROCESS_GROUPS, processTexts, searchIn, templateTexts, type BusinessGroup, type CatalogAnswers, type CatalogAsk, type CatalogItem, type CatalogNeed, type ProcessGroup } from '@crm/shared/config/catalog';
import type { TemplateInfo } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { forbidden } from '../../../core/errors.ts';
import { registerOperation, type OperationContext } from '../../../core/operations.ts';
import { createFromCatalog, listCatalog, planCatalog } from '../../config/catalog.ts';
import { choose } from '../names.ts';

/** Самое подходящее сверху. */
export const catalogFound = (search = '', group?: ProcessGroup): CatalogItem[] => searchIn(listCatalog().filter((x) => !group || x.group === group), search, processTexts);

/** Шаблоны бизнеса так, как их читают программа и агент. */
export const templatesFound = (list: TemplateInfo[], search = '', group?: BusinessGroup) => searchIn(list.filter((t) => !group || t.card?.group === group), search, templateTexts).map((t) => ({
  id: t.id, name: t.name, about: t.about, ready: t.builtin, group: t.card && BUSINESS_GROUPS[t.card.group].name, fits: t.card?.fits ?? [], lacks: t.card?.lacks ?? '', later: (t.card?.later ?? []).map((k) => LATER[k].name),
  contents: t.contents.map((c) => (c.names.length ? `${tr(c.title)}: ${c.names.join(', ')}` : tr(c.title))),
}));

/** Каталог создаёт с полными правами владельца ключа, поэтому сам ключ сужает его теми же запретами, что и документ настройки. */
function builder(ctx: OperationContext) {
  if (!can(ctx.caller.user.access, 'processes')) throw forbidden(tr('Тому, от чьего имени работает ключ, нельзя менять процессы'));
  return ctx.caller.user;
}
const denied = (ctx: OperationContext) => ({ deny: ['loss', 'remove', ...(ctx.rights.extras.includes('roles') ? [] : ['rights']), ...(ctx.rights.extras.includes('code') ? [] : ['code'])] as ('rights' | 'code' | 'loss' | 'remove')[] });
export const catalogOne = (name: string): CatalogItem => choose(listCatalog(), name, tr('Процесса «{name}» в каталоге нет. Посмотрите список ещё раз', { name }));

const process = z.string().min(1).max(200).describe('Процесс из catalog.list: id или название');
const word = z.string().max(120);
export const catalogAnswers = {
  name: z.string().trim().max(120).optional().describe('Как назвать процесс. Без этого название из каталога'),
  numbers: z.record(word, z.union([z.number(), z.string().max(20)])).optional().describe('Пороги, сроки и часы, которые у каждого свои: ключ из asks и число, время пишут как 09:00. Без ответа останется обычное значение'),
  use: z.record(word, word).optional().describe('Что из вашей системы имеется в виду: адрес из needs и ключ или название своего. "+" создать новое, "" оставить место пустым. Чего здесь нет, подставится само'),
  fields: z.record(word, word).optional().describe('То же для полей баз: ключ поля из needs и ключ или название своего поля'),
  open: z.record(word, z.array(z.enum(OPENS)).max(OPENS.length)).optional().describe('Что открыть своей роли, которая этого ещё не видит: адрес роли из needs и список: process это сам процесс, bases это закрытые от неё базы из needs. Без ответа права ролей не меняются'),
  start: z.array(word).max(200).optional().describe('Кому открыть кнопку запуска: ключи или названия своих ролей, ["*"] все, какие есть. Без ответа права ролей не меняются, и запустят процесс только те, кто назван в starts.ready'),
};
const said = ({ name, numbers, use, fields, open, start }: CatalogAnswers): CatalogAnswers => ({ name, numbers, use, fields, open, start });
const option = z.object({ value: z.string().describe('Ключ'), label: z.string().describe('Название') });
const needSchema = z.object({
  ref: z.string().describe('Адрес: его пишут в use'), title: z.string().describe('База, роль, статья, счёт'), name: z.string().describe('Как это названо в каталоге'), why: z.array(z.string()).describe('Что делает роль'),
  value: z.string().describe('Что подставлено сейчас. "+" будет создано, "" место останется пустым'), mayCreate: z.boolean().describe('Можно ли создать новое'), options: z.array(option).describe('Что есть в системе'),
  maybe: z.string().nullable().describe('Похожая своя база, в которой нет уверенности. Спросите человека, одно ли это и то же, и назовите её в use'),
  fields: z.array(z.object({ key: z.string().describe('Ключ: его пишут в fields'), name: z.string().describe('Поле'), type: z.string().describe('Вид поля'), value: z.string().describe('Своё поле, "+" или пусто'), options: z.array(option).describe('Подходящие поля') })).describe('Поля своей базы, которыми пользуется процесс'),
  opens: z.object({ may: z.boolean().describe('Можно ли открыть отсюда. Нет: права роли меняет администратор'), process: z.boolean().describe('Роль не увидит сам процесс'), bases: z.array(z.string()).describe('Базы, которые нужны процессу, а роли закрыты') }).nullable().describe('Чего не увидит своя роль, пока ей этого не откроют. Спросите человека и назовите роль в open'),
});
const startSchema = z.object({
  every: z.boolean().describe('Процесс задуман для каждого сотрудника: спросите человека, открыть ли его всем'), ready: z.array(z.string()).describe('Роли, которые запустят его и так. Пусто: только администратор'),
  options: z.array(option).describe('Кому его ещё можно открыть: их пишут в start'), value: z.array(z.string()).describe('Кому он откроется сейчас. "*" все роли'), may: z.boolean().describe('Можно ли открыть отсюда. Нет: права ролей меняет администратор'),
}).nullable().describe('Кто запускает процесс кнопкой. null: он запускается иначе');
const todoSchema = z.array(z.string()).describe('Что сделать после создания, чтобы процесс заработал: назначить людей, завести строки, выбрать валюту. Передайте это человеку');
const askSchema = z.object({
  key: z.string().describe('Ключ: его пишут в numbers'), name: z.string().describe('Вопрос'), hint: z.string().describe('Пояснение'), kind: z.enum(['number', 'money', 'time']).describe('Целое число, сумма в основной валюте или время'),
  value: z.union([z.number(), z.string()]).describe('Что стоит сейчас'), min: z.number().describe('Наименьшее'), max: z.number().describe('Наибольшее. У времени не нужно'),
});
export const catalogAsk = ({ key, name, hint, kind, value, min, max }: CatalogAsk) => ({ key, name, hint, kind, value, min, max });
export const catalogNeed = (n: CatalogNeed) => ({
  ref: n.ref, title: n.title, name: n.name, why: n.why, value: n.value, mayCreate: n.may, options: n.options, maybe: n.maybe ?? null, fields: (n.fields ?? []).map(({ key, name, type, value, options }) => ({ key, name, type, value, options })),
  opens: n.opens ? { may: n.opens.may, process: n.opens.process, bases: n.opens.bases } : null,
});

registerOperation({
  id: 'catalog.list', title: mark('Каталог процессов'), about: mark('Готовые процессы по группам: согласование платежа, заявка на отпуск, новая заявка с сайта и другие. Начните с него, если просят «сделай процесс для…»: готовый проще поправить, чем собрать новый.'), scope: 'config', kind: 'read',
  words: mark('готовый процесс каталог библиотека образец заготовка пример catalog library ready process'),
  input: z.object({ search: z.string().max(200).optional().describe('Обычные слова: отпуск, оплата, склад'), group: z.enum(Object.keys(PROCESS_GROUPS) as [ProcessGroup, ...ProcessGroup[]]).optional().describe('Только эта группа') }), example: { search: 'отпуск' },
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id'), name: z.string().describe('Название'), group: z.string().describe('Группа'), about: z.string().describe('Чем полезен'), start: z.string().describe('Чем запускается'), from: z.array(z.string()).describe('Из каких шаблонов. Пусто: из общей библиотеки') })).describe('Процессы') }),
  run: async (q, ctx) => {
    builder(ctx);
    return { items: catalogFound(q.search, q.group).map((x) => ({ id: x.id, name: x.name, group: PROCESS_GROUPS[x.group].name, about: x.about, start: x.start, from: x.from })) };
  },
});
registerOperation({
  id: 'catalog.card', title: mark('Процесс из каталога'), about: mark('Шаги словами и что процессу нужно: какая ваша база, роль, статья и счёт. Похожее уже подставлено, остальное можно ответить в use и fields. Свои пороги и сроки пишут в numbers. Ничего не записывает. Возвращает stamp для catalog.create и doc: тот же процесс документом настройки, если перед созданием его нужно поправить.'), scope: 'config', kind: 'read', own: true,
  words: mark('карточка готового процесса что нужно вопросы catalog card'), input: z.object({ process, ...catalogAnswers }), example: { process: 'day_off' },
  output: z.object({
    id: z.string().describe('id'), name: z.string().describe('Название'), about: z.string().describe('Чем полезен'), start: z.string().describe('Чем запускается'), steps: z.array(z.string()).describe('Шаги по порядку. Отступ: шаг внутри ветки'), needs: z.array(needSchema).describe('Что нужно процессу'),
    asks: z.array(askSchema).describe('Числа и время, которые у каждой компании свои. Обычные уже стоят, другие пишут в numbers'),
    starts: startSchema,
    blanks: z.array(z.string()).describe('Что останется пустым: до публикации это заполняют в черновике'), notes: z.array(z.string()).describe('О чём сказать человеку до создания: кому процесс не откроется, что помешает ему в выбранных базах, есть ли уже такой же'), todo: todoSchema, changes: z.array(z.string()).describe('Что создастся'), problems: z.array(z.string()).describe('Почему создать нельзя'), stamp: z.string().describe('Отпечаток для catalog.create'),
    doc: z.record(z.string(), z.unknown()).describe('Документ настройки с этим процессом: его понимают config.plan и config.apply'),
  }),
  run: async ({ process: name, ...a }, ctx) => {
    const user = builder(ctx);
    const item = catalogOne(name);
    const p = await planCatalog(ctx.app, user, item.id, said(a), denied(ctx));
    return {
      id: item.id, name: p.name, about: item.about, start: p.item.start, steps: p.item.steps.map((s) => `${'  '.repeat(s.level)}${s.text}`), needs: p.needs.map(catalogNeed), asks: p.asks.map(catalogAsk), starts: p.start, blanks: p.blanks, notes: p.notes, todo: p.todo,
      changes: p.plan.changes.map((c) => c.title), problems: p.plan.problems.map((x) => x.text), stamp: p.plan.stamp, doc: p.doc as unknown as Record<string, unknown>,
    };
  },
});
registerOperation({
  id: 'catalog.create', title: mark('Создать процесс из каталога'), about: mark('Создаёт черновик вместе с тем, чего не хватало, одной операцией. Процесс не работает, пока его не опубликуют. Отменить можно в истории настройки.'), scope: 'config', kind: 'write', own: true, words: mark('добавить готовый процесс из каталога catalog create'),
  input: z.object({ process, ...catalogAnswers, stamp: z.string().min(1).max(200).describe('Отпечаток из catalog.card с теми же ответами') }), example: { process: 'day_off', use: { 'roles.owner': FRESH }, stamp: '…' },
  output: z.object({ id: z.string().describe('id процесса'), key: z.string().describe('Адрес в документе настройки без «processes.»'), name: z.string().describe('Название'), blanks: z.array(z.string()).describe('Что осталось заполнить'), todo: todoSchema, history: z.number().nullable().describe('Номер записи в истории') }),
  trace: (out) => ({ process: out.id, history: out.history }),
  run: async ({ process: name, stamp, ...a }, ctx) => {
    const user = builder(ctx);
    const r = await createFromCatalog(ctx.app, user, catalogOne(name).id, said(a), { ...denied(ctx), stamp, source: 'agent', label: tr('{agent}: каталог, «{name}»', { agent: ctx.caller.via.name, name: catalogOne(name).name }) });
    return { id: r.id, key: r.key, name: r.name, blanks: r.blanks, todo: r.todo, history: r.historyId };
  },
});
