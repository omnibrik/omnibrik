// Разбор файла модуля. Файл писал посторонний, поэтому незнакомое свойство, лишняя вложенность и чужие имена это ошибка, а не молчание.
import { z } from 'zod';
import { FIELD_TYPES, type Json } from '@crm/shared/fields';
import { LANGS, tr, type Lang } from '@crm/shared/i18n';
import { HOOK_EVENT_IDS } from '@crm/shared/operations';
import { compareVersions, EVERY_HANDLER, hostFits, hostsOf, isHost, OLDEST_FORMAT, PLUGIN_FORMAT, PLUGIN_MAX, type Handler, type PluginFile } from '@crm/shared/plugin';
import { config } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { inputError, listScopes } from '../../core/operations.ts';
import { needUrl } from '../connections/net.ts';
import { ownVersion } from '../system/version.ts';
import { ownPart, PARTS } from './parts.ts';

export const CRM_VERSION: string = ownVersion().version;

/** Просто строка или { ru, en }: хватит и одного языка. */
const words = (max: number) => {
  const text = z.string().trim().min(1).max(max);
  return z.union([text, z.strictObject(Object.fromEntries(Object.keys(LANGS).map((l) => [l, text.optional()])) as Record<Lang, z.ZodOptional<typeof text>>).refine((x) => Object.keys(x).length > 0, 'Нужен текст хотя бы на одном языке')]);
};
export const PLUGIN_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
const local = z.string().regex(/^[a-zA-Z][\w-]{0,39}$/, 'Имя: латинские буквы, цифры, дефис и подчёркивание, начинается с буквы');
const fnName = z.string().regex(/^[A-Za-z$][\w$]{0,59}$/, 'Имя функции из code').refine((x) => !['constructor', 'prototype', 'toString', 'valueOf', 'default'].includes(x), 'Это имя занято');
const version = z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}(-[\w.]{1,20})?$/, 'Версия вида 1.2.0');
const host = z.string().trim().toLowerCase().max(200).refine(isHost, 'Нужно имя сервера без https:// и пути, например api.example.com или *.example.com');
/** Адрес базы или процесса модуля либо id настройки, в которой их выбирают. */
const object = z.string().max(100);

const minutes = z.number().int().min(0).max(525_600);
const handler: z.ZodType<Handler> = z.union([
  z.strictObject({ fn: fnName.describe('Функция, которую экспортирует code') }),
  z.strictObject({ url: z.string().max(500).regex(/^\/[^\s]*$/, 'Путь на сервере разработчика, начинается с /').describe('Путь от service.url: туда уйдёт подписанный запрос') }),
  z.strictObject({ tool: z.string().min(1).max(200).describe('Инструмент сервера из mcp') }),
]);
const FIELDS = ['text', 'long', 'number', 'money', 'date', 'datetime', 'bool', 'list', 'multi', 'phone', 'email', 'url', 'file', 'user', 'team', 'currency'] as const satisfies (keyof typeof FIELD_TYPES)[];
const field = z.strictObject({
  id: local.describe('Имя значения в коде'), name: words(120).describe('Название для людей'), type: z.enum(FIELDS).describe('Тип'), required: z.boolean().optional().describe('Обязательное'), hint: words(300).optional().describe('Пояснение'),
  options: z.array(z.strictObject({ id: z.string().min(1).max(60), label: words(200) })).max(300).optional().describe('Варианты для list и multi'), currency: z.string().max(10).optional().describe('Валюта для money'),
});
const bases = z.array(object).max(50).default([]).describe('Адреса баз модуля (bases.rooms) или id настроек, где базу выбирают. Пусто: все, что открыты модулю');
const processes = z.array(object).max(50).default([]).describe('Адреса процессов модуля (processes.order) или id настроек. Пусто: все, что открыты модулю');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время ЧЧ:ММ');

const setting = z.strictObject({
  id: local, name: words(120), about: words(1000).optional(), kind: z.enum(['text', 'long', 'number', 'bool', 'choice', 'secret', 'base', 'field', 'process']).describe('secret: пароль или ключ, код не видит его значения; base, process: администратор выбирает свой объект, и модуль получает к нему доступ; field: поле этой базы'),
  required: z.boolean().optional(), default: z.unknown().optional().describe('Обычное значение. Текст можно на нескольких языках: { "ru": "Здравствуйте", "en": "Hello" }'), options: z.array(z.strictObject({ id: z.string().min(1).max(60), label: words(200) })).min(1).max(100).optional().describe('Для choice'),
  of: local.optional().describe('Для field: id настройки с базой'), host: host.optional().describe('Для secret: единственный адрес, на который его можно отправить'),
});

const shape = z.strictObject({
  format: z.number().int().describe('Версия договора'),
  id: z.string().max(60).regex(PLUGIN_ID, 'Имя модуля: автор, точка, название латиницей, например example.stock').describe('Имя модуля навсегда. По нему узнают обновление'),
  name: words(80).describe('Название'), about: words(2000).describe('Что он делает, для администратора'), version, author: z.strictObject({ name: z.string().trim().min(1).max(100), url: z.url({ protocol: /^https$/ }).max(500).optional() }).describe('Кто написал'),
  crm: version.describe('С какой версии CRM работает'), icon: z.string().regex(/^[a-z0-9-]{1,40}$/).default('package').describe('Значок из набора CRM'),
  rights: z.array(z.strictObject({
    scope: z.string().max(40).describe('Раздел разрешений: bases, processes, inbox, files, people, reports, money… personal: поля с отметкой «Личное»'), level: z.enum(['read', 'write', 'remove']).describe('read смотреть, write и менять, remove ещё и удалять'),
    of: z.enum(['own', 'chosen', 'all']).default('all').describe('own: только базы, процессы и отчёты самого модуля; chosen: выбранные в его настройках; all: все'), why: words(300).describe('Зачем это нужно. Прочитает администратор'),
  })).max(40).default([]).describe('Права. Чего здесь нет, того модуль не сделает'),
  hosts: z.array(z.strictObject({ host, why: words(300) })).max(30).default([]).describe('Адреса, куда crm.fetch может отправить данные'),
  needs: z.array(z.string().max(60).regex(PLUGIN_ID)).max(20).default([]).describe('Модули, чьи шаги стоят в процессах этого'),
  settings: z.array(setting).max(40).default([]).describe('Что заполнит администратор'),
  config: z.record(z.string().max(40), z.unknown()).default({}).describe('Часть единого документа настройки: { bases: { rooms: { … } }, processes: { … } }. Любой текст для людей можно написать на нескольких языках: { "ru": "Склад", "en": "Warehouse" }. Компания получит свой'),
  steps: z.array(z.strictObject({ id: local, name: words(80), about: words(500).optional(), inputs: z.array(field).max(40).default([]), outputs: z.array(field).max(40).default([]), run: handler, waitHours: z.number().min(0.1).max(720).default(24).describe('Сколько ждать результата, если сервер ответил 202') })).max(50).default([]).describe('Свои шаги процессов. Функция получает значения входов и возвращает объект с выходами'),
  events: z.array(z.strictObject({ on: z.enum(HOOK_EVENT_IDS as [string, ...string[]]), run: handler, bases, processes })).max(50).default([]).describe('Что вызвать, когда в CRM что-то случилось'),
  schedule: z.array(z.strictObject({
    id: local, run: handler, every: z.enum(['min', 'hour', 'day', 'week', 'month']), day: z.number().int().min(1).max(28).default(1), time: time.default('09:00'), n: z.number().int().min(1).max(1440).optional().describe('Раз в сколько минут (от 5) или часов'),
    days: z.array(z.number().int().min(1).max(7)).max(7).optional(), last: z.boolean().optional(), workdays: z.boolean().optional(),
  }).refine((x) => x.every !== 'min' || (x.n ?? 5) >= 5, 'Чаще раза в пять минут нельзя')).max(20).default([]).describe('Что вызывать по времени'),
  buttons: z.array(z.strictObject({ id: local, name: words(60), icon: z.string().max(40).default('zap'), place: z.enum(['row', 'request', 'form']).describe('row карточка строки, request заявка, form форма строки'), bases, processes, confirm: words(300).optional(), run: handler })).max(30).default([]).describe('Кнопки'),
  hooks: z.array(z.strictObject({ id: local, name: words(100), run: handler, answer: z.boolean().default(false).describe('true: чужой сервис ждёт то, что вернёт функция') })).max(20).default([]).describe('Адреса для входящих запросов'),
  channels: z.array(z.strictObject({
    id: local, name: words(60), icon: z.string().max(40).default('message-circle'), address: z.enum(['phone', 'email', 'nick', 'id']), text: z.number().int().min(1).max(50_000).default(4000), files: z.number().int().min(0).max(10).default(0), first: z.boolean().default(false), send: handler.optional(),
    note: words(60).optional().describe('Пометка рядом с названием: «неофициально»'), oneByOne: z.boolean().default(false).describe('Канал пишет с обычного аккаунта компании. Рассылок через него не будет, процессам нужно разрешение администратора, писать первыми можно тоже только с разрешения'),
    firstBy: z.enum(['phone', 'nick']).optional().describe('Для address: "id". По чему начать переписку: адрес придёт как phone:12025550123 или nick:anna, настоящий верните в address'), replyHours: z.number().int().min(1).max(720).optional().describe('Сколько часов после слов клиента сервис принимает ответ'),
    acts: z.strictObject({ edit: minutes, remove: minutes, react: minutes, read: minutes, typing: minutes }).partial().optional().describe('Что умеет act и сколько минут после отправки: 0 без срока. edit правка, remove удаление у клиента, react отклик, read «прочитано», typing «печатает»'),
    reactions: z.array(z.string().min(1).max(20)).max(100).optional().describe('Отклики, которые принимает сервис'), voice: z.array(z.enum(['audio/ogg', 'audio/mp4', 'audio/wav'])).min(1).max(3).optional().describe('Какой звук сервис примет как голосовое, лучшее первым: audio/ogg это OPUS, один канал'), act: handler.optional().describe('Функция для acts'),
  }).refine((x) => !x.acts || !!x.act, 'Для acts нужна функция act')).max(10).default([]).describe('Каналы переписки. Входящее модуль передаёт операцией channels.receive'),
  panels: z.array(z.strictObject({
    id: local, name: words(80), place: z.enum(['row', 'request', 'section']), bases, processes,
    view: z.union([z.strictObject({ blocks: fnName.describe('Функция возвращает { blocks: […] }') }), z.strictObject({ html: local.describe('Имя страницы из pages') }), z.strictObject({ url: z.string().max(500).describe('Адрес страницы разработчика: https://… или путь от service.url') })]),
    actions: z.array(fnName).max(50).default([]).describe('Функции, которые может вызвать эта страница'), height: z.number().int().min(60).max(4000).default(320),
  })).max(20).default([]).describe('Панели и страницы'),
  check: handler.optional().describe('Функция проверки связи: возвращает { ok, text }'),
  service: z.strictObject({ url: z.string().max(500) }).optional().describe('Программа разработчика на своём сервере'),
  mcp: z.strictObject({ url: z.string().max(500), name: words(80), key: local.optional().describe('id настройки вида secret с ключом'), header: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,60}$/).default('Authorization') }).optional().describe('Сервер MCP: его инструменты станут шагами процессов'),
  code: z.string().max(PLUGIN_MAX).default('').describe('Модуль JavaScript с export async function. Работает внутри CRM в песочнице, система доступна через объект crm'),
  pages: z.record(z.string().regex(/^[a-zA-Z][\w-]{0,39}$/), z.string().max(PLUGIN_MAX)).default({}).describe('Свои страницы: { имя: HTML }'),
  sign: z.strictObject({ key: z.string().max(100), value: z.string().max(200) }).optional().describe('Подпись автора'),
});
export const fileSchema = shape;

const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
/** Имена, которыми можно испортить чужие объекты, и вложенность, на которой споткнётся разбор. */
function scan(v: unknown, depth: number): void {
  if (typeof v !== 'object' || v === null) return;
  if (depth > 60) throw bad('Файл модуля вложен слишком глубоко');
  for (const k of Object.keys(v)) {
    if (!Array.isArray(v) && FORBIDDEN.includes(k)) throw bad(tr('В файле модуля есть запрещённое имя «{name}»', { name: k }));
    scan((v as Record<string, unknown>)[k], depth + 1);
  }
}

const twice = (list: { id: string }[]) => list.map((x) => x.id).find((id, i, all) => all.indexOf(id) !== i);

/** Разделы разрешений, которые модулю не дают: через них он поменял бы сами правила. */
export const CLOSED_SCOPES = ['config', 'system', 'sandbox', 'modules'];
export const modulesScopes = () => listScopes().filter((s) => !CLOSED_SCOPES.includes(s.id));

export const PERSONAL = 'personal';
/** Значки, которые есть в интерфейсе: web/src/ui/icon-set.ts. Вместо незнакомого видно знак вопроса. */
export const ICON_NAMES = `table-2 database layout-dashboard workflow list-checks clipboard-check badge-check users user id-card handshake briefcase building-2 store shopping-cart package package-open box truck tag gift key wallet banknote coins credit-card receipt landmark arrow-left-right repeat inbox calculator scale chart-column target globe link server code bot zap monitor smartphone gamepad-2 phone mail message-circle send headphones megaphone bell calendar clock file-text folder-open book-open graduation-cap image camera search eye shield lock settings wrench house map-pin car plane rocket star award heart flag scissors stethoscope percent rotate-ccw circle-x`.split(' ');

/** Файл как объект или текст. Возвращает разобранный модуль либо ошибку, которая говорит автору, что исправить. */
export function readFile(raw: unknown): PluginFile {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null);
  if (Buffer.byteLength(text) > PLUGIN_MAX) throw new AppError(413, 'large', tr('Файл модуля больше 1 МБ'));
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw bad('Это не файл модуля: внутри не JSON');
    }
  }
  scan(value, 0);
  const format = (value as { format?: unknown } | null)?.format;
  if (typeof format !== 'number') throw bad('Это не файл модуля: нет поля format');
  if (format > PLUGIN_FORMAT) throw bad('Модуль написан для более новой CRM. Сначала обновите систему');
  if (format < OLDEST_FORMAT) throw bad('Модуль написан по договору, который больше не поддерживается. Попросите автора обновить его');
  const r = shape.safeParse(value, { error: inputError });
  if (!r.success) {
    const fields = Object.fromEntries(r.error.issues.slice(0, 20).map((i) => [i.path.join('.') || 'file', i.code === 'unrecognized_keys' ? tr('незнакомое свойство {names}', { names: i.keys.join(', ') }) : tr(i.message)]));
    throw new AppError(400, 'bad', tr('Файл модуля записан с ошибкой: {list}', { list: Object.entries(fields).slice(0, 5).map(([k, v]) => `${k}: ${v}`).join('; ') }), fields);
  }
  const f = r.data as PluginFile;
  check(f);
  return f;
}

function check(f: PluginFile): void {
  if (compareVersions(f.crm, CRM_VERSION) > 0) throw bad(tr('Модулю нужна CRM не ниже {need}, а у вас {have}. Сначала обновите систему', { need: f.crm, have: CRM_VERSION }));
  for (const [name, list] of Object.entries({ settings: f.settings, steps: f.steps, schedule: f.schedule, buttons: f.buttons, hooks: f.hooks, channels: f.channels, panels: f.panels })) {
    const id = twice(list as { id: string }[]);
    if (id) throw bad(tr('{part}: имя «{id}» встречается дважды', { part: name, id }));
  }
  const settings = new Map(f.settings.map((s) => [s.id, s]));
  for (const s of f.settings) {
    if (s.kind === 'choice' && !s.options?.length) throw bad(tr('Настройка «{id}»: нужны варианты options', { id: s.id }));
    if (s.kind === 'field' && settings.get(s.of ?? '')?.kind !== 'base') throw bad(tr('Настройка «{id}»: of должно называть настройку вида base', { id: s.id }));
    if (s.kind === 'secret' && s.default !== undefined) throw bad(tr('Настройка «{id}»: секрет нельзя записать в файл', { id: s.id }));
  }
  const scopes = new Map(modulesScopes().map((s) => [s.id, s]));
  for (const r of f.rights) {
    if (r.scope === PERSONAL) {
      if (r.level !== 'read' || r.of !== 'all') throw bad('Право personal бывает только таким: level read');
      continue;
    }
    const s = scopes.get(r.scope);
    if (!s) throw bad(tr('Права «{name}» модулю не дают. Можно: {list}', { name: r.scope, list: [...scopes.keys(), PERSONAL].join(', ') }));
    if (r.of !== 'all' && !s.objects) throw bad(tr('Право «{name}» бывает только на раздел целиком: уберите of', { name: r.scope }));
    if (r.of === 'chosen' && !['bases', 'processes'].includes(r.scope)) throw bad(tr('Право «{name}»: of chosen бывает только у bases и processes', { name: r.scope }));
    if (s.levels && !s.levels.includes(r.level)) throw bad(tr('Право «{name}»: такой ступени нет, есть {list}', { name: r.scope, list: s.levels.filter((l) => l !== 'none').join(', ') }));
  }
  for (const h of EVERY_HANDLER(f)) {
    if ('fn' in h && !f.code.trim()) throw bad(tr('Функция «{name}» названа, а в code пусто', { name: h.fn }));
    if ('url' in h && !f.service) throw bad(tr('Путь «{name}» назван, а service.url не указан', { name: h.url }));
    if ('tool' in h && !f.mcp) throw bad(tr('Инструмент «{name}» назван, а mcp не указан', { name: h.tool }));
  }
  if (f.service) needUrl(f.service.url);
  if (f.mcp) {
    needUrl(f.mcp.url);
    if (f.mcp.key && settings.get(f.mcp.key)?.kind !== 'secret') throw bad('mcp.key должен называть настройку вида secret');
  }
  for (const p of f.panels) {
    if ('html' in p.view && !Object.hasOwn(f.pages, p.view.html)) throw bad(tr('Панель «{id}»: страницы «{name}» нет в pages', { id: p.id, name: p.view.html }));
    if ('blocks' in p.view && !f.code.trim()) throw bad(tr('Функция «{name}» названа, а в code пусто', { name: p.view.blocks }));
    if ('url' in p.view) {
      if (p.view.url.startsWith('/') && !f.service) throw bad(tr('Путь «{name}» назван, а service.url не указан', { name: p.view.url }));
      const url = needUrl(panelUrl(f, p.view.url));
      // Страница с адреса самой CRM получила бы её куки: рамка защищает только от чужого адреса.
      if (url.host === new URL(config.publicUrl).host) throw bad('Страница модуля не может лежать на адресе самой CRM');
    }
  }
  const hosts = hostsOf(f).map((h) => h.host);
  for (const s of f.settings) if (s.host && !hosts.includes(s.host)) throw bad(tr('Настройка «{id}»: адреса «{host}» нет в hosts', { id: s.id, host: s.host }));
  for (const part of Object.keys(f.config)) if (!(part in PARTS)) throw bad(tr('Раздел «{name}» в модуле быть не может. Можно: {list}', { name: part, list: Object.keys(PARTS).join(', ') }));
  const named = (list: string[], part: 'bases' | 'processes', where: string) => {
    for (const x of list) {
      const [p, key] = x.split('.');
      const ok = key ? p === part && ownPart(p) && Object.hasOwn((f.config[p] ?? {}) as object, key) : settings.get(x)?.kind === (part === 'bases' ? 'base' : 'process');
      if (!ok) throw bad(tr('{where}: «{name}» это не объект модуля и не настройка, где его выбирают', { where, name: x }));
      if (!f.rights.some((r) => r.scope === part && (r.of === 'all' || r.of === (key ? 'own' : 'chosen')))) throw bad(tr('{where}: на «{name}» у модуля нет права. Добавьте в rights { "scope": "{part}", "level": "read", "of": "{of}" }', { where, name: x, part, of: key ? 'own' : 'chosen' }));
    }
  };
  for (const x of [...f.events.map((e) => ({ ...e, id: e.on })), ...f.buttons, ...f.panels]) {
    named(x.bases, 'bases', x.id);
    named(x.processes, 'processes', x.id);
  }
}
export const panelUrl = (f: PluginFile, url: string): string => (url.startsWith('/') ? new URL(url, f.service!.url).href : url);

/** Адрес, на который модуль хочет отправить данные: он должен быть среди тех, что видел администратор. */
export function needHost(allowed: string[], raw: string): URL {
  const url = needUrl(raw);
  if (!allowed.some((h) => hostFits(h, url))) throw bad(tr('Адреса «{host}» нет среди разрешённых модулю. Автор добавляет его в hosts, а администратор одобряет', { host: url.host }));
  return url;
}

export const plain = (v: unknown): Json => JSON.parse(JSON.stringify(v ?? null)) as Json;
