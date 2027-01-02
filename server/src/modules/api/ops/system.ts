// Обслуживание: логотип, корзина, шаблоны, секреты, ссылки и версии процессов, неудачные отправки, пределы просмотров.
// Само устройство системы меняет документ настройки; здесь то, чего в нём нет.
import { Readable } from 'node:stream';
import { z } from 'zod';
import type { AiAsk } from '@crm/shared/ai';
import type { CalcResult, CalculatorItem } from '@crm/shared/calculator';
import type { StartLink } from '@crm/shared/builder';
import { BUSINESS_GROUPS, type BusinessGroup } from '@crm/shared/config/catalog';
import type { TemplateInfo } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import type { DeliveryView } from '@crm/shared/operations';
import { isCovered, type Json } from '@crm/shared/fields';
import type { RowContact } from '@crm/shared/talk';
import { calcDefaults } from '@crm/shared/calculator';
import { config } from '../../../config.ts';
import { bad, conflict, forbidden, missing } from '../../../core/errors.ts';
import { registerOperation, registerScope, type OperationContext } from '../../../core/operations.ts';
import { loadFields } from '../../../core/rows.ts';
import { seeTemplate } from '../../config/templates.ts';
import { choose, findBase, findField, findProcess, humanValues, ref, refSchema, time, toStored, valuesInput, valuesOutput, whoIs, type Named } from '../names.ts';
import { templatesFound } from './catalog.ts';
import { fromStrangers } from './strangers.ts';
import { addFile, messageTemplate } from './talk.ts';

registerScope({
  id: 'system', name: mark('Обслуживание'), about: mark('Логотип, корзина, шаблоны, ссылки и версии процессов, неудачные отправки, пределы просмотров'), levels: ['none', 'read', 'write', 'remove'],
  // Читают эти операции от прав владельца, поэтому здесь только то, что нужно для изменений.
  caps: { write: ['settings', 'processes', 'sections'] },
});
const like = z.string().min(1).max(200);
const done = z.object({ id: z.string().describe('id') });

// ——— Логотип ———

registerOperation({
  id: 'brand.logo', title: mark('Поставить логотип'), about: mark('Картинка PNG, JPG или WebP до 1 МБ (в PDF вставятся только PNG и JPG): файлом в base64 или id файла, который загрузил этот же ключ. file: null убирает логотип. Название и цвет меняет настройка, раздел brand.'), scope: 'system', kind: 'write', words: mark('логотип картинка компании эмблема значок поменять logo brand image'),
  input: z.object({ file: z.guid().nullable().optional().describe('id файла из files.add. null: убрать логотип'), content: z.base64().max(1_500_000).optional().describe('Или сама картинка в base64'), dark: z.boolean().default(false).describe('true: логотип для тёмного вида'), phone: z.boolean().default(false).describe('true: вместо логотипа это квадратный значок CRM на экране телефона, только PNG. Без него значок получается из логотипа') }),
  example: { file: '0199f1c0-0000-7000-8000-000000000000' }, output: z.object({ logo: z.string().nullable().describe('id файла'), before: z.string().nullable().describe('id прежнего файла') }), trace: (out) => ({ logo: out.logo }), back: (out) => (out.before ? null : tr('Убрать: write brand.logo с file: null')),
  run: async (q, ctx) => {
    if ((q.file === undefined) === (q.content === undefined)) throw bad(tr('Укажите что-то одно: file или content'));
    const key = q.phone ? 'iconId' : q.dark ? 'logoDarkId' : 'logoId';
    const [old] = await ctx.sql<{ id: string | null }[]>`select value ->> ${key} as id from settings where key = 'brand'`;
    const logo = q.content ? (await addFile(ctx, { name: 'logo', mime: 'application/octet-stream', body: Readable.from([Buffer.from(q.content, 'base64')]) })).id : q.file!;
    await ctx.call('PUT', '/brand', { [key]: logo });
    return { logo, before: old?.id ?? null };
  },
});

// ——— Корзина ———

/** Что можно вернуть из архива: таблица, маршрут и чем это важно. */
const BINS = {
  bases: { name: mark('Базы'), url: '/bases' }, fields: { name: mark('Поля баз'), url: '/fields' }, processes: { name: mark('Процессы'), url: '/processes' }, reports: { name: mark('Отчёты'), url: '/reports' }, sections: { name: mark('Разделы меню'), url: '/sections' },
  kb_sections: { name: mark('Разделы базы знаний'), url: '/knowledge/sections' }, mailboxes: { name: mark('Почтовые ящики'), url: '/mail/boxes', effect: 'send' }, channel_accounts: { name: mark('Подключения каналов'), url: '/channels/accounts', effect: 'send' },
  calculators: { name: mark('Калькуляторы'), url: '/calculators' }, papers: { name: mark('Шаблоны документов'), url: '/papers' }, teams: { name: mark('Отделы и команды'), url: '/teams' }, connections: { name: mark('Подключённые сервисы'), url: '/connections', effect: 'send' }, webhooks: { name: mark('Веб-хуки'), url: '/webhooks', effect: 'send' },
  accounts: { name: mark('Счета'), url: '/finance/accounts' }, categories: { name: mark('Статьи'), url: '/finance/categories' }, projects: { name: mark('Проекты'), url: '/finance/projects' }, companies: { name: mark('Наши компании'), url: '/finance/companies' },
  deductions: { name: mark('Удержания и взносы'), url: '/finance/deductions', effect: 'money' }, pay_schemes: { name: mark('Схемы оплаты'), url: '/finance/pay-schemes' }, rate_sets: { name: mark('Наборы курсов'), url: '/finance/rate-sets' }, rate_sources: { name: mark('Свои источники курсов'), url: '/finance/rate-sources' },
  grade_lines: { name: mark('Линейки уровней'), url: '/motivation/lines' }, grades: { name: mark('Уровни'), url: '/motivation/grades', effect: 'money' }, commission_rules: { name: mark('Правила комиссий'), url: '/motivation/rules', effect: 'money' }, promotion_rules: { name: mark('Условия повышения'), url: '/motivation/promotions', effect: 'money' },
} as const satisfies Record<string, { name: string; url: string; effect?: 'send' | 'money' }>;
const BIN = z.enum(Object.keys(BINS) as [keyof typeof BINS, ...(keyof typeof BINS)[]]);
const binText = later(() => tr('Раздел: {list}', { list: Object.entries(BINS).map(([k, v]) => `${k} (${tr(v.name).toLowerCase()})`).join(', ') }));
const binned = (ctx: OperationContext, kind: keyof typeof BINS) =>
  ctx.sql<{ id: string; name: string; at: Date; base: string | null }[]>`select t.id, t.name, t.archived_at as at, ${kind === 'fields' ? ctx.sql`b.name` : ctx.sql`null`} as base from ${ctx.sql(kind)} t ${kind === 'fields' ? ctx.sql`join bases b on b.id = t.base_id and b.archived_at is null` : ctx.sql``} where t.archived_at is not null order by t.archived_at desc limit 200`;

registerOperation({
  id: 'trash.list', title: mark('Что лежит в корзине'), about: mark('Удалённые строки одной базы, пока не вышел срок хранения (обычно 30 дней, настройка server.keep.trash), если названа база. Без неё удалённые базы, поля, процессы, отчёты и прочее устройство системы. Строки возвращает rows.restore, остальное trash.restore.'), scope: ['system', 'bases'], kind: 'read', words: mark('удалённое корзина архив вернуть восстановить deleted trash bin'),
  input: z.object({ base: like.optional().describe('База: показать её удалённые строки и поля'), kind: BIN.optional().describe(binText) }), example: { base: 'Клиенты' },
  output: z.object({ items: z.array(z.object({ kind: z.string().describe('rows или раздел корзины'), id: z.string().describe('id'), name: z.string().describe('Название'), at: time.describe('Когда удалено'), by: z.string().nullable().describe('Кто удалил строку'), reason: z.string().optional().describe('Почему удалил') })).describe('Удалённое, свежее сверху') }),
  run: async (q, ctx) => {
    if (q.base) {
      const { base } = await findBase(ctx, q.base);
      const t = await ctx.call<{ rows: { id: string; title: string; deletedAt: string; deletedBy: string | null; reason: string | null }[]; fields: { id: string; name: string; deletedAt: string }[] }>('GET', `/bases/${base.id}/trash`);
      if (await fromStrangers(ctx.sql, { rows: t.rows.map((r) => r.id) })) ctx.foreign();
      const names = await whoIs(ctx, t.rows.map((r) => r.deletedBy));
      return {
        items: [...t.rows.map((r) => ({ kind: 'rows', id: r.id, name: r.title, at: new Date(r.deletedAt).toISOString(), by: ref(names, r.deletedBy)?.name ?? null, ...(r.reason ? { reason: r.reason } : {}) })), ...t.fields.map((f) => ({ kind: 'fields', id: f.id, name: f.name, at: new Date(f.deletedAt).toISOString(), by: null }))],
      };
    }
    ctx.need('system', '*');
    // Названия удалённого видит тот, кому открыты настройки.
    await ctx.whole('GET', '/secrets');
    const items = [];
    for (const kind of q.kind ? [q.kind] : BIN.options) for (const x of await binned(ctx, kind)) items.push({ kind, id: x.id, name: x.base ? `${x.name} (${x.base})` : x.name, at: x.at.toISOString(), by: null });
    return { items: items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 300) };
  },
});
registerOperation({
  id: 'trash.restore', title: mark('Вернуть из корзины'), about: mark('Возвращает удалённую базу, поле, процесс, отчёт и другое устройство системы вместе с данными. Настройку, которую агент менял сам, проще вернуть undo_config.'), scope: 'system', kind: 'write', words: mark('восстановить удалённую базу отменить удаление restore undelete'),
  input: z.object({ kind: BIN.describe(binText), item: like.describe('Название или id из trash.list') }), example: { kind: 'bases', item: 'Склад' }, output: z.object({ id: z.string().describe('id'), name: z.string().describe('Название') }), trace: (out, q) => ({ kind: q.kind, id: out.id }),
  run: async (q, ctx) => {
    const bin: { url: string; effect?: 'send' | 'money' } = BINS[q.kind];
    if (bin.effect) ctx.effect(bin.effect);
    const x = choose(await binned(ctx, q.kind), q.item, tr('«{name}» в корзине нет', { name: q.item }));
    await ctx.whole('POST', `${bin.url}/${x.id}/restore`);
    return { id: x.id, name: x.name };
  },
});

// ——— Шаблоны ———

registerOperation({
  id: 'templates.list', title: mark('Готовые шаблоны'), about: mark('Наборы устройства системы: готовые, по группам дел, и сохранённые в компании. Видно, что внутри, кому подойдёт и чего в наборе нет: последнее скажите человеку до установки.'), scope: ['system', 'config'], kind: 'read', words: mark('шаблон отрасль заготовка типовой набор template'),
  input: z.object({ search: z.string().max(200).optional().describe('Обычные слова: ногти, автосервис, магазин'), group: z.enum(Object.keys(BUSINESS_GROUPS) as [BusinessGroup, ...BusinessGroup[]]).optional().describe('Только эта группа') }), example: { search: 'магазин' },
  output: z.object({ items: z.array(z.object({
    id: z.string().describe('id'), name: z.string().describe('Название'), about: z.string().describe('Описание'), ready: z.boolean().describe('true: поставляется с системой'), group: z.string().nullable().describe('Группа дел. null: шаблон сохранили в компании'),
    fits: z.array(z.string()).describe('Кому ещё подойдёт'), lacks: z.string().describe('Чего в нём нет'), later: z.array(z.string()).describe('Что подключить потом'), contents: z.array(z.string()).describe('Что внутри'),
  })).describe('Шаблоны, самые подходящие первыми') }),
  run: async (q, ctx) => ({ items: templatesFound(await ctx.whole<TemplateInfo[]>('GET', '/config/templates'), q.search, q.group) }),
});
registerOperation({
  id: 'templates.save', title: mark('Сохранить шаблон'), about: mark('Из устройства этой системы, целиком или только названные части. Данных и секретов в шаблоне нет.'), scope: 'system', kind: 'write', words: mark('сохранить настройку как шаблон save template'),
  input: z.object({ name: z.string().trim().min(1).max(100).describe('Название'), about: z.string().max(1000).default('').describe('Описание'), pick: z.array(z.string().max(200)).max(2000).optional().describe('Что взять, адресами из get_structure: "bases", "processes.oplata". Без этого всё') }),
  example: { name: 'Отдел продаж', pick: ['bases', 'processes'] }, output: done, trace: (out) => ({ template: out.id }), back: (out) => tr('Удалить: run templates.remove с template: "{id}"', { id: out.id }),
  run: async (q, ctx) => ctx.whole<{ id: string }>('POST', '/config/templates', q),
});
registerOperation({
  id: 'templates.remove', title: mark('Удалить свой шаблон'), about: mark('Из корзины шаблон не вернуть, поэтому перед удалением он сохраняется файлом: его можно загрузить на экране шаблонов.'), scope: 'system', kind: 'remove', effect: 'forever', words: 'delete template',
  input: z.object({ template: like.describe('Шаблон: название или id') }), example: { template: 'Отдел продаж' }, output: done.extend({ copy: z.string().describe('id файла с шаблоном'), url: z.string().describe('Где скачать файл') }), trace: (out) => ({ template: out.id, file: out.copy }), back: (out) => tr('Копия шаблона: {url}. Её загружают на экране настроек «Шаблоны»', { url: out.url }),
  run: async (q, ctx) => {
    const t = choose(await ctx.sql<Named[]>`select id, name from config_templates order by name`, q.template, tr('Своего шаблона «{name}» нет', { name: q.template }));
    const { doc, partial } = await seeTemplate(ctx.sql, ctx.caller.user, t.id);
    // Копия вышла бы неполной, а сам шаблон уже не вернуть.
    if (partial) throw forbidden(tr('В шаблоне «{name}» есть разделы, которые вам не открыты. Удалить его может администратор', { name: t.name }));
    const f = await addFile(ctx, { name: `${t.name.replace(/[\\/:*?"<>|]/g, ' ')}.json`, mime: 'application/json', body: Readable.from([Buffer.from(JSON.stringify(doc, null, 2))]) });
    // Обычный брошенный файл уборка удалит через сутки, а этот должен дождаться человека.
    await ctx.sql`update files set used_at = now() where id = ${f.id}`;
    await ctx.whole('DELETE', `/config/templates/${t.id}`);
    return { id: t.id, copy: f.id, url: `${config.publicUrl}/api/files/${f.id}` };
  },
});

// ——— Секреты ———

const secretName = z.string().trim().min(1).max(60).describe('Имя секрета');
registerOperation({
  id: 'secrets.list', title: mark('Секреты'), about: mark('Имена паролей и ключей, которыми пользуются процессы и сервисы, и где каждый нужен. Значений в ответе нет.'), scope: ['system', 'config'], kind: 'read', words: mark('ключи пароли токены secrets api keys'), input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ name: z.string().describe('Имя'), usedIn: z.array(z.string()).describe('Где используется') })).describe('Секреты') }),
  run: async (_q, ctx) => ({ items: (await ctx.whole<{ name: string; usedIn: string[] }[]>('GET', '/secrets')).map(({ name, usedIn }) => ({ name, usedIn })) }),
});
registerOperation({
  id: 'secrets.save', title: mark('Записать секрет'), about: mark('Новый пароль или ключ для процессов и сервисов, или новое значение старого. Обратно значение не прочитать. Лучше, если его впишет сам человек: Настройки, «Секреты».'), scope: 'system', kind: 'write', extra: 'secrets', words: mark('добавить ключ пароль токен заменить secret api key'),
  input: z.object({ name: secretName, value: z.string().min(1).max(10_000).describe('Значение'), replace: z.boolean().default(false).describe('true: заменить значение, прежнее не вернуть') }), example: { name: 'Ключ доставки', value: 'example' }, output: z.object({ name: z.string().describe('Имя') }), trace: (out) => ({ secret: out.name }),
  run: async (q, ctx) => {
    if (q.replace) ctx.effect('forever');
    await ctx.call('POST', '/secrets', q);
    return { name: q.name };
  },
});
registerOperation({
  id: 'secrets.remove', title: mark('Удалить секрет'), about: mark('Только если им никто не пользуется. Значение не вернуть.'), scope: 'system', kind: 'remove', extra: 'secrets', effect: 'forever', words: 'delete secret',
  input: z.object({ name: secretName }), example: { name: 'Ключ доставки' }, output: z.object({ name: z.string().describe('Имя') }), trace: (out) => ({ secret: out.name }), back: () => tr('Значение секрета система не показывает и копии не делает. Если он ещё нужен, человек впишет его заново'),
  run: async (q, ctx) => {
    await ctx.call('POST', '/secrets/delete', { name: q.name });
    return { name: q.name };
  },
});

// ——— Процессы и заявки ———

registerOperation({
  id: 'processes.link', title: mark('Ссылка запуска процесса'), about: mark('Адрес анкеты или веб-хука процесса, который запускают по ссылке. renew: true выпускает новую, старая сразу перестаёт работать.'), scope: 'system', kind: 'write', words: mark('анкета форма ссылка для клиентов адрес веб-хука public form link'),
  input: z.object({ process: like.describe('Процесс: название или id'), renew: z.boolean().default(false).describe('true: заменить ссылку новой') }), example: { process: 'Заявка с сайта' }, output: z.object({ url: z.string().describe('Адрес'), active: z.boolean().describe('Принимает ли заявки') }), trace: (_out, q) => ({ renew: q.renew }),
  run: async (q, ctx) => {
    const p = choose(await ctx.sql<Named[]>`select id, name from processes where archived_at is null order by name`, q.process, tr('Процесса «{name}» нет', { name: q.process }));
    const { link } = await ctx.whole<{ link: StartLink | null }>('GET', `/processes/${p.id}/link`);
    if (link && !q.renew) return link;
    // По старой ссылке уже могут идти клиенты, вернуть её нельзя.
    if (link) ctx.effect('forever');
    return (await ctx.whole<{ link: StartLink }>('POST', `/processes/${p.id}/link`)).link;
  },
});
registerOperation({
  id: 'processes.versions', title: mark('Версии процесса'), about: mark('Кто и когда публиковал процесс. restore возвращает прошлую версию в черновик, опубликовать её надо отдельно: publish_process.'), scope: 'system', kind: 'write', words: mark('прошлая версия процесса откатить вернуть старый version history rollback'),
  input: z.object({ process: like.describe('Процесс: название или id'), restore: z.number().int().min(1).optional().describe('Номер версии, которую вернуть в черновик') }), example: { process: 'Оплата счёта' },
  output: z.object({ id: z.string().describe('id процесса'), restored: z.number().nullable().describe('Какая версия теперь в черновике'), items: z.array(z.object({ version: z.number().describe('Номер'), at: time.describe('Когда опубликована'), by: z.string().nullable().describe('Кто опубликовал'), live: z.boolean().describe('Работает сейчас') })).describe('Версии, свежая сверху') }), trace: (out) => ({ process: out.id, restored: out.restored }),
  run: async (q, ctx) => {
    const p = choose(await ctx.sql<(Named & { draft_rev: number; published: number | null })[]>`select id, name, draft_rev, published from processes where archived_at is null order by name`, q.process, tr('Процесса «{name}» нет', { name: q.process }));
    if (q.restore) await ctx.whole('POST', `/processes/${p.id}/versions/${q.restore}/restore`, { rev: p.draft_rev });
    else await ctx.whole('GET', `/processes/${p.id}`);
    const list = await ctx.sql<{ version: number; at: Date; by: string | null }[]>`select v.version, v.published_at as at, u.name as by from process_versions v left join users u on u.id = v.published_by where v.process_id = ${p.id} order by v.version desc limit 50`;
    return { id: p.id, restored: q.restore ?? null, items: list.map((v) => ({ version: v.version, at: v.at.toISOString(), by: v.by, live: v.version === p.published })) };
  },
});
registerOperation({
  id: 'processes.file', title: mark('Файл для инструкции процесса'), about: mark('Картинка, видео или документ для инструкции шага: полученный id ставят в guide через update_process.'), scope: 'system', kind: 'write', words: mark('инструкция картинка видео обучение приложить guide image attachment'),
  input: z.object({ process: like.describe('Процесс: название или id'), name: z.string().trim().min(1).max(200).describe('Имя файла с расширением'), mime: z.string().max(100).default('application/octet-stream').describe('Вид содержимого, например image/png'), content: z.base64().max(4_200_000).describe('Содержимое в base64, до 3 МБ') }), example: { process: 'Оплата счёта', name: 'shag.png', mime: 'image/png', content: 'iVBORw0KGgo=' },
  output: z.object({ id: z.string().describe('id файла'), name: z.string().describe('Имя') }), trace: (out) => ({ file: out.id }),
  run: async (q, ctx) => {
    const p = choose(await ctx.sql<Named[]>`select id, name from processes where archived_at is null order by name`, q.process, tr('Процесса «{name}» нет', { name: q.process }));
    // Этот адрес открыт тем, кто может менять процесс.
    await ctx.whole('GET', `/processes/${p.id}/learning`);
    const f = await addFile(ctx, { name: q.name, mime: q.mime, body: Readable.from([Buffer.from(q.content, 'base64')]) });
    await ctx.sql`update files set used_at = now() where id = ${f.id}`;
    await ctx.sql`insert into guide_files (file_id, process_id) values (${f.id}, ${p.id})`;
    return { id: f.id, name: f.name };
  },
});
async function needRequest(ctx: OperationContext, id: string): Promise<{ process_id: string; status: string }> {
  const [r] = await ctx.sql<{ process_id: string; status: string }[]>`select process_id, status from requests where id = ${id}`;
  if (!r || !ctx.may('processes', r.process_id, 'read')) throw missing(tr('Такой заявки нет, или она не открыта этому ключу'));
  return r;
}
registerOperation({
  id: 'requests.retry', title: mark('Повторить упавший шаг'), about: mark('Заявка остановилась с ошибкой: после исправления причины шаг пробует снова. Причину покажет requests.get.'), scope: 'processes', kind: 'write', effect: 'outside', words: mark('ошибка заявка остановилась зависла продолжить повторить шаг retry failed'),
  input: z.object({ request: z.guid().describe('id заявки') }), example: { request: '0199f1c0-0000-7000-8000-000000000000' }, output: done, trace: (out) => ({ request: out.id }),
  run: async (q, ctx) => {
    ctx.need('processes', (await needRequest(ctx, q.request)).process_id);
    await ctx.whole('POST', `/requests/${q.request}/retry`);
    return { id: q.request };
  },
});
registerOperation({
  id: 'requests.reveal', title: mark('Открыть скрытое значение заявки'), about: mark('Секрет или скрытая часть телефона и почты в полях заявки. Каждое открытие попадает в журнал и считается в пределе просмотров. Не вызывайте без прямой просьбы человека.'), scope: 'processes', kind: 'read', extra: 'secrets',
  input: z.object({ request: z.guid().optional().describe('id заявки'), issued: z.number().int().positive().optional().describe('Или id выдачи из tasks.get: поле выданной строки'), field: like.describe('Поле: название или id') }), example: { request: '0199f1c0-0000-7000-8000-000000000000', field: 'Телефон' }, output: z.object({ value: z.string().describe('Значение целиком') }),
  run: async (q, ctx) => {
    if (!q.request === !q.issued) throw bad(tr('Укажите что-то одно: request или issued'));
    if (q.issued) {
      const [i] = await ctx.sql<{ base_id: string; process_id: string; row_id: string }[]>`select base_id, process_id, row_id from issued_rows where id = ${q.issued} and user_id = ${ctx.user.id}`;
      if (!i || !ctx.may('processes', i.process_id, 'read')) throw missing(tr('Такой выданной строки нет'));
      const f = findField(await loadFields(ctx.sql, i.base_id), q.field);
      if (f.personal && !ctx.rights.extras.includes('personal')) throw missing(tr('Поля «{name}» нет, или оно не открыто этому ключу', { name: q.field }));
      if (await fromStrangers(ctx.sql, { rows: [i.row_id] })) ctx.foreign();
      return ctx.call<{ value: string }>('POST', `/issued/${q.issued}/reveal`, { field: f.id });
    }
    await needRequest(ctx, q.request!);
    const r = await ctx.call<{ fields: Parameters<typeof findField>[0] }>('GET', `/requests/${q.request}`);
    const f = findField(r.fields, q.field);
    if (f.personal && !ctx.rights.extras.includes('personal')) throw missing(tr('Поля «{name}» нет, или оно не открыто этому ключу', { name: q.field }));
    if (!isCovered(f)) throw bad(tr('Поле «{name}» не скрыто: его значение есть в requests.get', { name: f.name }));
    if (await fromStrangers(ctx.sql, { requests: [q.request!] })) ctx.foreign();
    return ctx.call<{ value: string }>('POST', `/requests/${q.request}/reveal`, { field: f.id });
  },
});
registerOperation({
  id: 'tasks.resume', title: mark('Вернуться к отложенной задаче'), about: mark('Снимает отметку «Не получается», которую ставит tasks.stuck: работа над задачей продолжается.'), scope: 'processes', kind: 'write', words: mark('продолжить задачу снять помеху resume'), input: z.object({ task: z.guid().describe('id задачи') }), example: { task: '0199f1c0-0000-7000-8000-000000000000' }, output: done, trace: (out) => ({ task: out.id }),
  run: async (q, ctx) => {
    const [t] = await ctx.sql<{ process_id: string }[]>`select r.process_id from tasks t join requests r on r.id = t.request_id where t.id = ${q.task}`;
    if (!t || !ctx.may('processes', t.process_id, 'read')) throw missing(tr('Такой задачи нет, или она не открыта этому ключу'));
    ctx.need('processes', t.process_id);
    await ctx.call('POST', `/tasks/${q.task}/resume`);
    return { id: q.task };
  },
});

// ——— Диалоги ———

const dialog = z.guid().describe('id диалога из dialogs.find');
registerOperation({
  id: 'dialogs.link', title: mark('Связать диалог со строкой клиента'), about: mark('Со старой строкой базы клиентов или с новой, которую создаст из fields. row: null отвязывает.'), scope: 'inbox', kind: 'write', words: mark('карточка клиента привязать лид из переписки создать клиента link client'),
  input: z.object({ dialog, row: z.guid().nullable().optional().describe('id строки клиента. null: отвязать'), fields: valuesInput.optional().describe('Поля новой строки клиента') }), example: { dialog: '0199f1c0-0000-7000-8000-000000000000', fields: { Имя: 'Анна' } }, output: z.object({ dialog: z.string().describe('id диалога'), row: z.string().nullable().describe('id строки клиента') }), trace: (out) => ({ ...out }),
  run: async (q, ctx) => {
    if (q.row === null) {
      await ctx.call('DELETE', `/inbox/${q.dialog}/row`);
      return { dialog: q.dialog, row: null };
    }
    if (!q.row === !q.fields) throw bad(tr('Укажите что-то одно: row или fields'));
    const [inbox] = await ctx.sql<{ base: string | null }[]>`select value ->> 'baseId' as base from settings where key = 'inbox'`;
    if (!inbox?.base) throw conflict(tr('База клиентов ещё не выбрана: настройка, раздел inbox'));
    const data = q.fields ? await toStored(ctx, (await findBase(ctx, inbox.base, 'create')).fields, q.fields) : {};
    const r = await ctx.call<{ rowId?: string; id?: string }>('POST', `/inbox/${q.dialog}/row`, q.row ? { rowId: q.row } : { data });
    return { dialog: q.dialog, row: q.row ?? r.rowId ?? r.id ?? null };
  },
});
registerOperation({
  id: 'dialogs.merge', title: mark('Соединить два диалога'), about: mark('Один человек писал с разных адресов: переписка второго диалога переходит в первый. Разделить обратно можно, отделив адрес. С cards объединяются и карточки клиентов: остаётся карточка первого, пустые поля дополняются из второй, а сама она уходит в корзину базы.'), scope: 'inbox', kind: 'write', words: mark('объединить дубли клиента склеить merge dialogs'),
  input: z.object({ dialog: dialog.describe('Диалог, который останется'), from: z.guid().describe('Диалог, который вольётся в него'), cards: z.boolean().default(false).describe('Объединить и строки клиентов, если они разные. Нужно право менять и удалять обе') }), example: { dialog: '0199f1c0-0000-7000-8000-000000000000', from: '0199f1c0-0000-7000-8000-000000000001' }, output: done, trace: (out, q) => ({ dialog: out.id, from: q.from }), back: () => tr('Разделить: write dialogs.split с адресом из dialogs.get'),
  run: async (q, ctx) => {
    if (q.cards) {
      const [{ base }] = await ctx.sql<{ base: string | null }[]>`select value ->> 'baseId' as base from settings where key = 'inbox' union all select null limit 1`;
      if (base) ctx.need('bases', base, 'remove');
    }
    await ctx.call('POST', `/inbox/${q.dialog}/merge`, { dialogId: q.from, rows: q.cards });
    return { id: q.dialog };
  },
});
registerOperation({
  id: 'dialogs.split', title: mark('Отделить адрес в свой диалог'), about: mark('Сообщения с этого адреса уходят в новый диалог.'), scope: 'inbox', kind: 'write', words: mark('разделить разные люди split dialog'),
  input: z.object({ dialog, contact: z.guid().describe('id адреса из dialogs.get') }), example: { dialog: '0199f1c0-0000-7000-8000-000000000000', contact: '0199f1c0-0000-7000-8000-000000000001' }, output: done.describe('Новый диалог'), trace: (out, q) => ({ dialog: q.dialog, to: out.id }),
  run: async (q, ctx) => {
    const r = await ctx.call<{ id: string }>('POST', `/inbox/${q.dialog}/split`, { contactId: q.contact });
    return { id: r.id };
  },
});
registerOperation({
  id: 'dialogs.request', title: mark('Запустить процесс из диалога'), about: mark('Заявка свяжется с перепиской: сообщения клиента будут видны в ней. Форму покажет processes.get.'), scope: 'inbox', kind: 'write', effect: 'outside', words: mark('создать заявку по сообщению клиента start request from chat'),
  input: z.object({ dialog, process: like.describe('Процесс: название или id'), fields: valuesInput.default({}) }), example: { dialog: '0199f1c0-0000-7000-8000-000000000000', process: 'Новая заявка', fields: {} }, output: z.object({ id: z.string().describe('id заявки'), no: z.number().describe('Номер'), url: z.string().describe('Адрес в CRM') }), trace: (out, q) => ({ request: out.id, dialog: q.dialog }),
  run: async (q, ctx) => {
    const p = await findProcess(ctx, q.process);
    ctx.need('processes', p.id, 'write');
    const r = await ctx.call<{ requestId: string; no: number }>('POST', `/inbox/${q.dialog}/requests`, { processId: p.id, data: await toStored(ctx, p.def.form, q.fields) });
    return { id: r.requestId, no: r.no, url: `${config.publicUrl}/requests/${r.requestId}` };
  },
});
registerOperation({
  id: 'messages.start', title: mark('Написать клиенту первыми'), about: mark('Начинает диалог с клиентом из строки базы: по телефону или почте, которые в ней записаны. Уходит настоящему человеку. Без channel ответ перечислит подходящие каналы.'), scope: 'inbox', kind: 'write', effect: 'clients', words: mark('новое сообщение клиенту из базы ватсап телеграм письмо first message whatsapp telegram email'),
  input: z.object({ row: z.guid().describe('id строки клиента'), channel: z.string().max(200).optional().describe('Канал, id'), account: z.string().max(200).optional().describe('С какого нашего номера: название. Нужно, если их у канала несколько'), text: z.string().trim().max(100_000).default('').describe('Текст'), template: messageTemplate.optional() }), example: { row: '0199f1c0-0000-7000-8000-000000000000', channel: 'whatsapp', text: 'Здравствуйте! Ваш заказ готов.' },
  output: z.object({ dialog: z.string().describe('id диалога') }), trace: (out, q) => ({ dialog: out.dialog, row: q.row }),
  run: async (q, ctx) => {
    if (!q.text === !q.template) throw bad(tr('Укажите что-то одно: text или template'));
    const c = await ctx.call<RowContact>('GET', `/rows/${q.row}/contact`);
    if (c.dialogId && !c.channels.some((x) => x.id === q.channel)) throw conflict(tr('С этим клиентом уже есть диалог {id}: пишите в него через messages.send', { id: c.dialogId }));
    if (!c.channels.length) throw conflict(tr('Написать некуда: в строке нет телефона или почты, до которых достаёт подключённый канал'));
    if (!q.channel) throw bad(tr('Укажите channel. Подходят: {list}', { list: [...new Set(c.channels.map((x) => `${x.id} (${x.name})`))].join(', ') }));
    if (!c.channels.some((x) => x.id === q.channel)) throw bad(tr('Через «{name}» первыми написать нельзя. Подходят: {list}', { name: q.channel, list: [...new Set(c.channels.map((x) => `${x.id} (${x.name})`))].join(', ') }));
    const ours = c.channels.filter((x) => x.id === q.channel && x.accountName);
    if (ours.length > 1 && !q.account) throw bad(tr('Укажите account. Подходят: {list}', { list: ours.map((x) => x.accountName).join(', ') }));
    const from = q.account ? choose(ours.map((x) => ({ id: x.account, name: x.accountName })), q.account, tr('Подключения «{name}» нет', { name: q.account })) : ours[0] && { id: ours[0].account };
    return { dialog: (await ctx.call<{ dialogId: string }>('POST', `/rows/${q.row}/contact`, { channel: q.channel, account: from?.id ?? '', text: q.text, template: q.template })).dialogId };
  },
});
registerOperation({
  id: 'messages.retry', title: mark('Отправить сообщение ещё раз'), about: mark('Для сообщения клиенту, которое не ушло: status failed в dialogs.get.'), scope: ['inbox', 'processes'], kind: 'write', effect: 'clients', words: mark('не отправилось повторить resend'), input: z.object({ message: z.guid().describe('id сообщения') }), example: { message: '0199f1c0-0000-7000-8000-000000000000' }, output: done, trace: (out) => ({ message: out.id }),
  run: async (q, ctx) => {
    await ctx.call('POST', `/inbox/messages/${q.message}/retry`);
    return { id: q.message };
  },
});
registerOperation({
  id: 'comments.change', title: mark('Исправить или убрать комментарий'), about: mark('Свой комментарий: новый текст, убрать или вернуть. Чужие правят их авторы.'), scope: ['processes', 'bases'], kind: 'write', words: mark('удалить комментарий отредактировать обсуждение edit delete comment'),
  input: z.object({ comment: z.guid().describe('id из comments.list'), text: z.string().trim().min(1).max(5000).optional().describe('Новый текст'), state: z.enum(['shown', 'removed']).optional().describe('removed: убрать, shown: вернуть') }), example: { comment: '0199f1c0-0000-7000-8000-000000000000', text: 'Договор подписан' }, output: done, trace: (out) => ({ comment: out.id }),
  run: async (q, ctx) => {
    if (!q.text === !q.state) throw bad(tr('Укажите что-то одно: text или state'));
    if (q.text) await ctx.call('PATCH', `/talk/messages/${q.comment}`, { text: q.text });
    else if (q.state === 'removed') await ctx.call('DELETE', `/talk/messages/${q.comment}`);
    else await ctx.call('POST', `/talk/messages/${q.comment}/restore`);
    return { id: q.comment };
  },
});

// ——— Калькуляторы ———

registerOperation({
  id: 'calculators.run', title: mark('Посчитать на калькуляторе'), about: mark('Без calculator: какие калькуляторы есть и какие у них поля. С ним: расчёт по введённым значениям.'), scope: ['reports', 'processes'], kind: 'read', words: mark('расчёт стоимости посчитать цену скидку смету calculator price quote'),
  input: z.object({ calculator: like.optional().describe('Калькулятор: название или id'), fields: valuesInput.default({}) }), example: { calculator: 'Стоимость доставки', fields: { Сумма: 12 } },
  output: z.object({ calculators: z.array(refSchema.extend({ about: z.string().describe('Описание'), fields: z.array(z.string()).describe('Поля для ввода') })).nullable().describe('Список, если калькулятор не назван'), result: valuesOutput.nullable().describe('Посчитанные строки'), problems: z.array(z.string()).describe('Что не посчиталось') }),
  run: async (q, ctx) => {
    const list = await ctx.whole<CalculatorItem[]>('GET', '/calculators');
    if (!q.calculator) return { calculators: list.map((c) => ({ id: c.id, name: c.name, about: c.about, fields: c.def.fields.map((f) => f.name) })), result: null, problems: [] };
    const c = choose(list, q.calculator, tr('Калькулятора «{name}» нет', { name: q.calculator }));
    const r = await ctx.whole<CalcResult>('POST', `/calculators/${c.id}/run`, { data: { ...calcDefaults(c.def), ...(await toStored(ctx, c.def.fields, q.fields)) } });
    const lines = c.def.lines.filter((l) => r.values[l.id] !== undefined);
    return { calculators: null, result: humanValues(lines.map((l) => ({ id: l.id, name: l.name, type: l.type, ...(l.currency ? { currency: l.currency } : {}) })) as never, r.values, (id) => id), problems: Object.values(r.errors ?? {}).map(String) };
  },
});

// ——— Что уходит наружу ———

const hookOf = async (ctx: OperationContext, wanted: string) => choose(await ctx.sql<Named[]>`select id, name from webhooks where archived_at is null order by name`, wanted, tr('Веб-хука «{name}» нет', { name: wanted }));
registerOperation({
  id: 'hooks.log', title: mark('Отправки веб-хуков'), about: mark('Что и когда ушло в другие программы и почему не дошло. Содержимого в ответе нет.'), scope: 'system', kind: 'read', words: mark('вебхук не доставлен интеграция ошибка отправки webhook delivery log'),
  input: z.object({ hook: like.optional().describe('Веб-хук: название или id'), state: z.enum(['waiting', 'ok', 'failed']).optional().describe('waiting: ждёт, ok: дошло, failed: не дошло'), before: z.guid().optional().describe('Отправки раньше этой') }), example: { state: 'failed' },
  output: z.object({ items: z.array(z.object({ id: z.string().describe('id отправки'), hook: refSchema.describe('Веб-хук'), event: z.string().describe('Событие'), state: z.string().describe('Состояние'), at: time.describe('Когда'), attempts: z.number().describe('Попыток'), status: z.number().nullable().describe('Код ответа'), error: z.string().nullable().describe('Почему не дошло') })).describe('Отправки, свежее сверху'), more: z.boolean().describe('Есть ещё') }),
  run: async (q, ctx) => {
    const r = await ctx.whole<{ items: DeliveryView[]; more: boolean }>('GET', `/webhooks/deliveries?${new URLSearchParams({ ...(q.hook ? { hook: (await hookOf(ctx, q.hook)).id } : {}), ...(q.state ? { state: q.state } : {}), ...(q.before ? { before: q.before } : {}) })}`);
    const names = new Map((await ctx.sql<Named[]>`select id, name from webhooks`).map((h) => [h.id, h.name]));
    return { items: r.items.map((d) => ({ id: d.id, hook: { id: d.hookId, name: names.get(d.hookId) ?? '' }, event: d.event, state: d.state, at: d.createdAt, attempts: d.attempts, status: d.status, error: d.error })), more: r.more };
  },
});
registerOperation({
  id: 'hooks.retry', title: mark('Отправить веб-хук ещё раз'), about: mark('Повторяет неудачную отправку, всё недоставленное одному получателю (hook и failed) или шлёт пробное событие, если назван только hook. Получатель узнает повтор по прежнему номеру.'), scope: 'system', kind: 'write', effect: 'outside', words: mark('повторить проверить вебхук test webhook'),
  input: z.object({ delivery: z.guid().optional().describe('id отправки из hooks.log'), hook: like.optional().describe('Веб-хук, которому послать пробное событие'), failed: z.boolean().optional().describe('Вместе с hook: повторить всё, что к нему не дошло, вместо пробного события') }), example: { hook: 'Сайт' },
  output: done.extend({ count: z.number().optional().describe('С failed: сколько отправок уйдёт ещё раз. id тогда от веб-хука') }), trace: (out): Record<string, Json> => (out.count === undefined ? { delivery: out.id } : { webhook: out.id, count: out.count }),
  run: async (q, ctx) => {
    if (!q.delivery === !q.hook) throw bad(tr('Укажите что-то одно: delivery или hook'));
    if (q.failed && !q.hook) throw bad(tr('Чтобы повторить всё, что не дошло, назовите веб-хук в hook'));
    if (q.hook && q.failed) {
      const { id } = await hookOf(ctx, q.hook);
      return { id, count: (await ctx.call<{ count: number }>('POST', `/webhooks/${id}/retry`)).count };
    }
    if (q.hook) return { id: (await ctx.call<{ id: string }>('POST', `/webhooks/${(await hookOf(ctx, q.hook)).id}/test`)).id };
    await ctx.call('POST', `/webhooks/deliveries/${q.delivery}/retry`);
    return { id: q.delivery! };
  },
});
registerOperation({
  id: 'services.permits', title: mark('Личные данные для сервисов и ИИ'), about: mark('Какие процессы хотят передать личные данные наружу, что именно и разрешено ли это.'), scope: ['system', 'config'], kind: 'read', words: mark('передача персональных данных разрешение сервис согласие share personal data'), input: z.object({}), example: {},
  output: z.object({ items: z.array(z.object({ process: refSchema.describe('Процесс'), to: z.string().describe('Кому'), target: z.string().describe('ai или id сервиса'), fields: z.array(z.object({ ref: z.string().describe('Адрес значения'), name: z.string().describe('Значение'), allowed: z.boolean().describe('Разрешено') })).describe('Что передаёт') })).describe('Просьбы процессов') }),
  run: async (_q, ctx) => ({ items: (await ctx.whole<AiAsk[]>('GET', '/connections/asks')).map((a) => ({ process: { id: a.processId, name: a.name }, to: a.to, target: a.target, fields: a.fields })) }),
});
registerOperation({
  id: 'services.permit', title: mark('Разрешить передавать личные данные'), about: mark('Одно значение одного процесса в один сервис или ИИ. allow: false запрещает: шаг остановится.'), scope: 'system', kind: 'write', words: mark('разрешить запретить передачу персональных данных сервису ии allow'),
  input: z.object({ process: like.describe('Процесс: название или id'), target: like.describe('ai или id сервиса из services.permits'), ref: like.describe('Адрес значения из services.permits'), allow: z.boolean().describe('true: разрешить, false: запретить') }), example: { process: 'Ответ клиенту', target: 'ai', ref: 'form.phone', allow: false }, output: done, trace: (out, q) => ({ process: out.id, target: q.target, allow: q.allow }),
  back: (_out, q) => tr('Вернуть: write services.permit с allow: {value}', { value: String(!q.allow) }),
  run: async (q, ctx) => {
    if (q.allow) ctx.effect('send');
    const p = choose(await ctx.sql<Named[]>`select id, name from processes where archived_at is null order by name`, q.process, tr('Процесса «{name}» нет', { name: q.process }));
    await ctx.whole('POST', '/connections/permits', { processId: p.id, target: q.target, ref: q.ref, allow: q.allow });
    return { id: p.id };
  },
});
registerOperation({
  id: 'services.check', title: mark('Проверить сервис'), about: mark('Отвечает ли подключённый сервис и какие у него инструменты. Новые инструменты сами не включаются: их включает настройка, раздел connections.'), scope: 'system', kind: 'write', own: true, words: mark('сервис не работает проверить связь интеграция check service connection'),
  input: z.object({ service: like.describe('Сервис: название или id') }), example: { service: 'Поиск' }, output: z.object({ id: z.string().describe('id сервиса'), status: z.string().describe('ok, error или login: нужно, чтобы человек вошёл заново'), error: z.string().nullable().describe('Что случилось'), tools: z.number().describe('Сколько инструментов') }), trace: (out) => ({ service: out.id, status: out.status }),
  run: async (q, ctx) => {
    const s = choose(await ctx.sql<Named[]>`select id, name from connections where archived_at is null order by name`, q.service, tr('Сервиса «{name}» нет', { name: q.service }));
    const v = await ctx.call<{ status: string; error: string | null; tools: unknown[] }>('POST', `/connections/${s.id}/check`);
    return { id: s.id, status: v.status, error: v.error, tools: v.tools.length };
  },
});

// ——— Пределы просмотров ———

registerOperation({
  id: 'guard.list', title: mark('Пределы и необычные просмотры'), about: mark('Кто сегодня упёрся в предел просмотров и у кого просмотров необычно много.'), scope: 'journal', kind: 'read', words: mark('предел просмотров исчерпан утечка подозрительно копирует базу view limit alert'), input: z.object({}), example: {},
  output: z.object({
    limits: z.array(z.object({ id: z.string().describe('id предела для guard.raise'), person: refSchema.describe('Сотрудник'), base: z.string().nullable().describe('База'), kind: z.string().describe('list: строки в списках, card: карточки, reveal: скрытые значения'), extra: z.number().describe('Сколько уже добавили') })).describe('Сегодняшние пределы'),
    alerts: z.array(z.object({ id: z.string().describe('id сигнала для guard.seen'), person: refSchema.describe('Сотрудник'), reasons: z.array(z.string()).describe('Что необычно'), at: time.describe('Когда'), seen: z.boolean().describe('Кто-то уже посмотрел') })).describe('Сигналы за 30 дней'),
  }),
  run: async (_q, ctx) => {
    const r = await ctx.whole<{ alerts: any[]; limits: any[] }>('GET', '/guard/summary');
    const alerts = await ctx.sql<{ id: string; user_id: string }[]>`select id, user_id from view_alerts where id = any(${r.alerts.map((a) => a.id)}::uuid[])`;
    const list = await ctx.sql<{ id: string; user_id: string; person: string; base: string | null; kind: string; extra: number }[]>`select l.id, l.user_id, u.name as person, b.name as base, l.kind, l.extra from view_limits l join users u on u.id = l.user_id left join bases b on b.id = l.base_id where l.id = any(${r.limits.map((l) => l.id)}::uuid[])`;
    return {
      limits: list.map((l) => ({ id: l.id, person: { id: l.user_id, name: l.person }, base: l.base, kind: l.kind, extra: Number(l.extra ?? 0) })),
      alerts: r.alerts.filter((a) => alerts.some((x) => x.id === a.id)).map((a) => ({ id: a.id, person: { id: a.userId, name: a.person }, reasons: [a.reasons].flat().map((x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x))), at: new Date(a.at).toISOString(), seen: !!a.seenBy })),
    };
  },
});
registerOperation({
  id: 'guard.raise', title: mark('Поднять предел просмотров'), about: mark('Сотрудник сможет сегодня открыть ещё столько строк или скрытых значений. Свой предел поднять нельзя.'), scope: 'people', kind: 'write', effect: 'access', words: mark('предел просмотров исчерпан добавить просмотры raise limit'),
  input: z.object({ limit: z.guid().describe('id предела из guard.list'), extra: z.number().int().min(1).max(1_000_000).describe('Сколько добавить') }), example: { limit: '0199f1c0-0000-7000-8000-000000000000', extra: 50 }, output: done, trace: (out, q) => ({ limit: out.id, extra: q.extra }), back: () => tr('Добавленное действует до конца дня'),
  run: async (q, ctx) => {
    await ctx.whole('POST', `/guard/limits/${q.limit}/raise`, { extra: q.extra });
    return { id: q.limit };
  },
});
registerOperation({
  id: 'guard.seen', title: mark('Отметить сигнал просмотренным'), about: mark('Необычные просмотры разобраны: сигнал перестаёт напоминать о себе администраторам. Сигнал о себе отметить нельзя.'), scope: 'people', kind: 'write', words: mark('сигнал разобран acknowledge alert'), input: z.object({ alert: z.guid().describe('id сигнала из guard.list') }), example: { alert: '0199f1c0-0000-7000-8000-000000000000' }, output: done, trace: (out) => ({ alert: out.id }),
  run: async (q, ctx) => {
    await ctx.whole('POST', `/guard/alerts/${q.alert}/seen`);
    return { id: q.alert };
  },
});
