// Устройство системы: посмотреть, сравнить, применить, вернуть.
import { z } from 'zod';
import { isObj, same, type HistoryItem, type Obj } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { ASK_BEFORE, ASK_KINDS, EXTRA_IDS, EXTRAS, LEVELS, levelOf, reaches, type AskKind } from '@crm/shared/operations';
import { mainCurrency } from '@crm/shared/money';
import { listScopes } from '../../../core/operations.ts';
import { AppError, bad, missing } from '../../../core/errors.ts';
import { allowed, applyConfig, exportDoc, openNames, planConfig, readContext, type Result, type RunOptions } from '../../config/engine.ts';
import { listHistory, undoDoc } from '../../config/history.ts';
import { configParts, getPart } from '../../config/registry.ts';
import { listTemplates, loadTemplate } from '../../config/templates.ts';
import { choose } from '../../api/names.ts';
import { templatesFound } from '../../api/ops/catalog.ts';
import { askHuman } from '../asks.ts';
import { asks, builds, changesOf, changesText, data, has, humanOnly, limitsOf, link, note, problemsError, say, setsUp, tainted, tool, warningsOf, whyAsked, type Agent, type Tool } from '../common.ts';
import type { Keep } from '@crm/shared/health';
import { loadRules } from '../../health/rules.ts';
import { Friendly } from '../friendly.ts';
import { loadWorkdays, zoned } from '../../engine/time.ts';
import { mine } from './process.ts';

interface Section {
  title: string;
  /** Ключ и название. Нет у разделов без отдельных объектов. */
  items?: Record<string, string>;
}
/** Разделы, до которых дотягивается и тот, у кого нет права на настройки: ему видны только его процессы. */
async function partsFor(a: Agent) {
  return a.sql.begin(async (tx) => {
    const names = await openNames(tx);
    const out: Record<string, Section> = {};
    const items = (list: { key: string; name: string }[]) => Object.fromEntries(list.map((x) => [x.key, x.name]));
    if (!setsUp(a, 'read')) {
      out.processes = { title: tr(getPart('processes')!.title), items: items(await mine(tx, a, names)) };
      return out;
    }
    for (const p of configParts()) {
      if (!allowed(a.user, p)) continue;
      const seen = p.single ? null : await p.visible?.(readContext(tx, names), a.user);
      out[p.key] = { title: tr(p.title), ...(p.single ? {} : { items: items(names.live(p.key).filter((x) => !seen || seen.includes(x.key))) }) };
    }
    return out;
  }) as Promise<Record<string, Section>>;
}

function may(a: Agent): Record<string, unknown> {
  const can: string[] = [];
  const cannot: string[] = [];
  if (a.rights.full) {
    return {
      full_access: tr('Всё, что может главный администратор'), ...(a.rights.full.until ? { until: a.rights.full.until } : {}),
      asks_human_before: ASK_KINDS.filter((k) => asks(a, k)).map((k) => tr(ASK_BEFORE[k].name)), ...(tainted(a) ? { why: tr('Недавно читали письма, переписку или формы клиентов, поэтому необратимое подтверждает человек') } : {}),
      cannot: [tr('Пароль, способы входа и роли самого владельца'), tr('Создавать ключи и подключения'), ...(has(a, 'secrets') ? [] : [tr('Видеть значения секретов')])],
    };
  }
  (builds(a, 'write') ? can : cannot).push(tr('Настраивать: процессы остаются черновиками'));
  for (const x of EXTRA_IDS) (has(a, x) ? can : cannot).push(tr(EXTRAS[x].name));
  for (const s of listScopes()) {
    if (s.id === 'config') continue;
    const level = levelOf(a.rights, s.id);
    const own = Object.entries(a.rights.scopes[s.id] ?? {}).filter(([id, l]) => id !== '*' && l !== 'none').length;
    (level !== 'none' || own ? can : cannot).push(`${tr(s.name)}${level !== 'none' ? `: ${tr(LEVELS[level]).toLowerCase()}` : own ? tr(': только выбранные, {n}', { n: own }) : ''}`);
  }
  return { can, cannot };
}

/** «Базы.Сделки», «bases.sdelki» и просто «bases» становятся адресом. */
function addressOf(f: Friendly, text: string, path: string): string {
  const dot = text.indexOf('.');
  const head = (dot < 0 ? text : text.slice(0, dot)).trim();
  const part = configParts().find((p) => p.key === head || p.title.toLowerCase() === head.toLowerCase());
  if (!part) {
    f.trouble.add(path, tr('Раздела «{name}» нет. Есть: {list}', { name: head, list: configParts().map((p) => `${p.key} (${p.title})`).join(', ') }));
    return text;
  }
  if (dot < 0 || part.single) return part.key;
  // У прав нет своих названий: их ключ это роль.
  return part.key === 'rights' ? f.find('roles', text.slice(dot + 1), path).replace(/^roles\./, 'rights.') : f.find(part.key, text.slice(dot + 1), path);
}

/** Что удалить. Поле базы и право роли лежат глубже объекта, и называть их тоже можно по имени: иначе ответ «удалять нечего» выдал бы опечатку за сделанное. */
function removalOf(f: Friendly, text: string, path: string): string {
  const [part, key, kind, ...rest] = text.split('.');
  if (kind === undefined) return addressOf(f, text, path);
  const at = addressOf(f, `${part}.${key}`, path);
  const name = rest.join('.');
  if (!name) return `${at}.${kind}`;
  if (at.startsWith('bases.') && kind === 'fields') return `${at}.fields.${f.field(at, name, path)}`;
  return `${at}.${kind}.${at.startsWith('rights.') && name !== '*' && getPart(kind) ? f.find(kind, name, path).replace(`${kind}.`, '') : name}`;
}

/** Личное поле делают обычным: после этого оно пойдёт и в ответы, и в чужие отчёты. */
function unmasked(r: Result): string[] {
  const was = (r.before.bases ?? {}) as Record<string, { name: string; fields?: Record<string, { name: string; personal?: boolean }> }>;
  const now = (r.after.bases ?? {}) as typeof was;
  return Object.entries(was).flatMap(([key, b]) => Object.entries(b.fields ?? {}).filter(([id, f]) => f.personal && now[key]?.fields?.[id] && !now[key].fields![id].personal).map(([, f]) => tr('«{name}»', { name: f.name })));
}
/** Секрет делают текстом, а у телефона открывают скрытую часть: значения увидят все, кому видно поле. */
function uncovered(r: Result): string[] {
  type Base = { fields?: Record<string, { name: string; type: string; mask?: number }> };
  const was = (r.before.bases ?? {}) as Record<string, Base>;
  const now = (r.after.bases ?? {}) as typeof was;
  return Object.entries(was).flatMap(([key, b]) => Object.entries(b.fields ?? {}).filter(([id, f]) => {
    const next = now[key]?.fields?.[id];
    return next && next.type !== 'secret' && (f.type === 'secret' || (f.mask !== undefined && (next.mask === undefined || next.mask > f.mask)));
  }).map(([, f]) => tr('«{name}»', { name: f.name })));
}
/** Права, с которыми роль становится почти администратором. */
const STRONG = ['roles', 'settings', 'agents'];
const strengthened = (r: Result): string[] => {
  type Rights = Record<string, { caps?: string[] }>;
  const [was, now] = [(r.before.rights ?? {}) as Rights, (r.after.rights ?? {}) as Rights];
  return Object.entries(now).filter(([key, x]) => x.caps?.some((c) => STRONG.includes(c) && !was[key]?.caps?.includes(c))).map(([key]) => key);
};
/** Включили или выключили ИИ внутри CRM, а поставщик, адрес и ключ прежние. */
const onlySwitch = (r: Result): boolean => {
  const { enabled: _was, ...was } = (r.before.ai ?? {}) as Obj;
  const { enabled: _now, ...now } = (r.after.ai ?? {}) as Obj;
  return same(was, now);
};
/** Какая галочка отвечает за раздел, где человек нужен по решению самого раздела. */
const HUMAN: Record<string, AskKind> = { grades: 'money', commissionRules: 'money' };

/** Всё в этой правке, о чём спрашивают человека, с галочкой, которая этим управляет. */
function reasons(a: Agent, r: Result): { ask: AskKind; why: string }[] {
  const out: { ask: AskKind; why: string }[] = [];
  for (const c of r.plan.changes) {
    const p = getPart(c.part);
    // Решение владельца: агент с полным доступом включает и выключает ИИ сам. Это обратимо, а поставщика и ключ уже выбрал человек.
    if (p?.outside && !(c.part === 'ai' && a.rights.full && onlySwitch(r))) out.push({ ask: 'send', why: tr('{what}: этот раздел отправляет данные за пределы CRM, поэтому применяет его человек', { what: c.title }) });
    const key = c.path.split('.')[1];
    const why = p?.human?.(p.single ? r.before[c.part] : (r.before[c.part] as Obj | undefined)?.[key], p.single ? r.after[c.part] : (r.after[c.part] as Obj | undefined)?.[key]);
    if (why) out.push({ ask: HUMAN[c.part] ?? 'access', why });
  }
  if (r.plan.changes.some((c) => c.part === 'signin')) out.push({ ask: 'access', why: tr('Способы входа решают, кто попадёт в CRM, поэтому применяет их человек') });
  const open = unmasked(r);
  if (open.length && !(has(a, 'roles') && has(a, 'personal'))) out.push({ ask: 'access', why: tr('Снимать отметку «Личное» с полей может только человек: {list}', { list: open.join(', ') }) });
  const bare = uncovered(r);
  if (bare.length) out.push({ ask: 'access', why: tr('Открыть скрытые значения для всех может только человек: {list}', { list: bare.join(', ') }) });
  const strong = a.rights.full ? strengthened(r) : [];
  if (strong.length) out.push({ ask: 'access', why: tr('Роль получит права почти как у администратора ({list}), поэтому применяет человек', { list: strong.join(', ') }) });
  const loss = r.plan.warnings.find((w) => w.kind === 'loss');
  if (loss) out.push({ ask: 'remove', why: `${loss.text}. ${tr('Такое изменение делает только человек')}` });
  return out;
}
/** Что в этой правке остаётся человеку. null: ничего. */
function forHuman(a: Agent, r: Result, removes: boolean): string | null {
  const x = [...(removes ? [{ ask: 'remove' as const, why: tr('Удалять может только человек') }] : []), ...reasons(a, r)].find((y) => asks(a, y.ask));
  const again = x && whyAsked(a, x.ask);
  return x ? (again ? `${x.why.replace(/\.$/, '')}.${again}` : x.why) : null;
}

/** Примеры это строки баз: ключ, которому строки закрыты, ставит набор без них. */
const mayRows = (a: Agent): boolean => !!a.rights.full || reaches(levelOf(a.rights, 'bases'), 'write');
const examples = z.boolean().default(true).describe('Добавить примеры строк, которые принёс набор: услуги, этапы. Что именно появится, видно в ответе в examples. false: поставить без них. Нужно право менять строки баз');
interface Compared {
  doc: Obj;
  options: RunOptions;
  result: Result;
  human: string | null;
}
/** Сначала всё, что агент может исправить сам, потом то, что решает человек. */
async function compare(a: Agent, q: { doc?: unknown; template?: string; examples: boolean }): Promise<Compared> {
  if (!q.doc === !q.template) throw bad(tr('Пришлите что-то одно: doc или template'));
  const ready = q.template ? await loadTemplate(a.sql, choose(await listTemplates(a.sql, a.user), q.template, tr('Шаблона «{name}» нет. Список: template_catalog', { name: q.template })).id) : null;
  const raw = ready ? { version: ready.doc.version, parts: ready.doc.parts, ...(ready.doc.examples ? { examples: ready.doc.examples } : {}) } : q.doc;
  // Документ часто присылают без обёртки parts. Удаление и тогда остаётся удалением, а не незнакомым разделом.
  const bare = (o: Obj) => { const { remove, examples, ...parts } = o; return { parts, ...(remove === undefined ? {} : { remove }), ...(examples === undefined ? {} : { examples }) }; };
  const given = isObj(raw) && !('parts' in raw) ? bare(raw) : raw;
  const f = await Friendly.open(a.sql, isObj(given) ? given : undefined);
  const doc = ready ? (given as Obj) : f.doc(given);
  for (const [i, x] of (Array.isArray(doc.remove) ? doc.remove : []).entries()) (doc.remove as string[])[i] = removalOf(f, String(x), `remove[${i}]`);
  f.trouble.end(tr('Документ не подошёл, ничего не изменено'));
  // Удаление и потеря значений не ошибка документа: такое агент готовит, а применяет человек.
  const options: RunOptions = { deny: limitsOf(a).deny.filter((d) => d !== 'loss' && d !== 'remove'), notes: ready?.notes, examples: q.examples && mayRows(a) };
  const result = await planConfig(a.app, a.user, doc, options);
  if (result.plan.problems.length) throw problemsError(result.plan);
  return { doc, options, result, human: forHuman(a, result, !!(doc.remove as string[] | undefined)?.length) };
}
const shown = (r: Result) => ({ changes: changesOf(r.plan.changes), warnings: warningsOf(r.plan.warnings), ...(r.plan.examples ? { examples: r.plan.examples } : {}) });

const doc = z.record(z.string(), z.unknown()).describe('Документ настройки: { parts: { bases: { sdelki: { name, fields: {…} } }, roles: {…} } }. Дополняет систему: чего в нём нет, то остаётся как было. Ссылки пишутся адресом «раздел.ключ» или «раздел.Название». Как устроен каждый раздел, рассказывает get_guide с topic: "config"');
const template = z.string().max(200).optional().describe('Вместо doc: готовый шаблон, название или id из template_catalog. Добавляет своё к тому, что уже есть');
/** Как вернуть удалённое и потерянное: чтобы агент сказал об этом человеку сразу. */
const wayBack = (removed: boolean, copies: boolean, keep: Keep): string => [
  tr('Применено. Вернуть назад: undo_config с этим history'), ...(removed ? [tr('Удалённые базы и поля лежат в корзине {n} {n|день|дня|дней}, строки вернутся вместе с ними', { n: keep.trash })] : []),
  ...(copies ? [tr('Прежние значения изменённых полей сохранены на {n} {n|день|дня|дней} и вернутся вместе с откатом', { n: keep.copies })] : []),
].join('. ');
const human = {
  ask_human: z.boolean().default(false).describe('true: не применять, а попросить человека. Он получит уведомление и кнопку. Нужно, когда ответ сказал, что такое делает только человек'),
  note: z.string().max(1000).default('').describe('Для ask_human: зачем это, одной-двумя фразами для человека'),
};
const dryRun = z.boolean().default(false).describe('true: только показать, что изменится, и ничего не записывать');

const historyView = (h: HistoryItem) => ({
  id: h.id, at: h.at, by: h.source === 'agent' ? tr('ИИ-агент «{name}»', { name: h.label }) : h.source === 'hand' ? tr('человек в интерфейсе') : h.source === 'undo' ? h.label : `${h.source}: ${h.label}`,
  ...(h.undoneBy ? { undone_by: h.undoneBy } : {}), ...(h.undoOf ? { undo_of: h.undoOf } : {}), changes: changesOf(h.changes),
});

export const setupTools: Tool[] = [
  tool({
    name: 'get_structure', title: mark('Что есть в системе'), hints: { reads: true, again: true }, when: () => true,
    about: mark('Перечень всего устройства CRM: ключи и названия баз, процессов, ролей, отчётов и остального, имена секретов, и что разрешено этому подключению. Вызывайте первым в начале работы. Без подробностей: их дают get_config и get_process.'),
    input: z.strictObject({ part: z.string().max(60).optional().describe('Только один раздел, например bases') }),
    async run(q, a) {
      const all = await partsFor(a);
      const f = q.part ? await Friendly.open(a.sql) : null;
      const only = f ? addressOf(f, q.part!, 'part').split('.')[0] : null;
      f?.trouble.end(tr('Такого раздела нет'));
      if (only && !all[only]) throw missing(tr('Раздел «{name}» этому подключению не открыт', { name: only }));
      const secrets = setsUp(a, 'read') ? (await a.sql<{ name: string }[]>`select name from secrets order by name`).map((s) => s.name) : [];
      return data({ crm: link('/'), today: zoned(new Date(), (await loadWorkdays(a.sql)).timezone).date, main_currency: mainCurrency(), access: may(a), parts: only ? { [only]: all[only] } : all, ...(only ? {} : { secret_names: secrets }) });
    },
  }),
  tool({
    name: 'template_catalog', title: mark('Готовые наборы для дела'), hints: { reads: true, again: true }, when: (a) => setsUp(a, 'read'),
    about: mark('Наборы под дело целиком: магазин, мастерская, агентство и другие, вместе с ролями, базами, процессами и отчётами. Вызывайте первым, когда систему собирают с нуля. Без template: список с поиском. С template: что именно появится. Перед установкой скажите человеку, чего в наборе нет (lacks). Ставит набор apply_config с template.'),
    input: z.strictObject({ search: z.string().max(200).optional().describe('Слова самого человека о его деле: чиню телефоны, делаю ногти'), template: z.string().max(200).optional().describe('id или название из списка') }),
    async run({ search, template: name }, a) {
      const list = await listTemplates(a.sql, a.user);
      if (name) return data(templatesFound([choose(list, name, tr('Шаблона «{name}» нет. Список: template_catalog', { name }))])[0], tr('Поставить: сначала plan_config с template, потом apply_config'));
      return data({ items: templatesFound(list, search).map(({ contents: _, ...t }) => t) }, tr('Что внутри набора: template_catalog с template'));
    },
  }),
  tool({
    name: 'get_config', title: mark('Прочитать настройку'), hints: { reads: true, again: true }, when: (a) => setsUp(a, 'read'),
    about: mark('Подробное описание выбранных разделов и объектов в том же виде, в котором их пишет apply_config. Вызывайте перед тем, как менять существующее. Процесс удобнее читать через get_process: там есть rev и замечания.'),
    input: z.strictObject({ pick: z.array(z.string().max(200)).min(1).max(50).describe('Что показать: ["bases.sdelki", "roles.Менеджер", "money"]. Раздел целиком: "bases"'), related: z.boolean().default(false).describe('true: добавить всё, на что выбранное ссылается') }),
    async run(q, a) {
      const f = await Friendly.open(a.sql);
      const pick = q.pick.map((x, i) => addressOf(f, x, `pick[${i}]`));
      f.trouble.end(tr('Не нашли, что показать'));
      const full = await exportDoc(a.sql, a.user, { pick });
      if (q.related) return data(full.parts);
      const parts = Object.fromEntries(Object.entries(full.parts).flatMap(([key, items]) => {
        if (pick.includes(key)) return [[key, items]];
        const own = Object.entries(items as Obj).filter(([k]) => pick.includes(`${key}.${k}`));
        return own.length ? [[key, Object.fromEntries(own)]] : [];
      }));
      return data(parts);
    },
  }),
  tool({
    name: 'plan_config', title: mark('Что изменит настройка'), hints: { reads: true, again: true }, when: (a) => setsUp(a, 'read'),
    about: mark('Проверяет документ настройки и показывает изменения по-русски, ничего не записывая. Ошибки приходят с адресом места и подсказкой, как исправить. Удобно собирать большой документ по частям.'),
    input: z.strictObject({ doc: doc.optional(), template, examples }),
    async run(q, a) {
      const { result, human: why } = await compare(a, q);
      return data({ ...shown(result), ...(why ? { needs_human: why } : {}) }, result.plan.changes.length ? tr('Документ подходит. Применить: apply_config с тем же doc') : tr('Менять нечего: система уже такая'));
    },
  }),
  tool({
    name: 'apply_config', title: mark('Применить настройку'), hints: { destroys: true, again: true }, when: (a) => setsUp(a, 'write'),
    about: mark('Меняет устройство системы: название, валюты, отделы, роли, базы и поля, меню, отчёты и остальное. Всё или ничего, одной записью в истории, которую возвращает undo_config. Процессы удобнее создавать через create_process; здесь они тоже остаются черновиками. Удалить объект: doc с remove: ["bases.staraya", "bases.sdelki.fields.telefon"]. Перед удалением и потерей значений обычно спрашивают человека: ответ скажет об этом.'),
    input: z.strictObject({ doc: doc.optional(), template, examples, dry_run: dryRun, ...human }),
    async run(q, a) {
      const { doc: ready, options, result, human: why } = await compare(a, q);
      if (!result.plan.changes.length) return data(shown(result), tr('Менять нечего: система уже такая'));
      if (q.ask_human && !q.dry_run) {
        const ask = await askHuman(a, { kind: 'config', title: changesText(result.plan.changes, false), note: q.note, payload: { doc: ready } });
        return data({ ...shown(result), ask: ask.id, url: ask.url }, tr('Ничего не применено. Человек получил просьбу, дайте ему и ссылку'));
      }
      if (q.dry_run) return data({ dry_run: true, ...shown(result), ...(why ? { needs_human: why } : {}) });
      if (why) throw humanOnly(why);
      const done = await applyConfig(a.app, a.user, ready, { ...options, stamp: result.plan.stamp, source: 'agent', label: a.caller.via.name });
      await note(a.sql, a, 'apply_config', { history: done.historyId });
      return data({ history: done.historyId, ...shown(done) }, wayBack(result.plan.changes.some((c) => c.kind === 'remove') || !!(ready.remove as unknown[] | undefined)?.length, done.copies > 0, (await loadRules(a.sql)).keep));
    },
  }),
  tool({
    name: 'undo_config', title: mark('Вернуть настройку назад'), hints: { destroys: true, again: true }, when: (a) => builds(a, 'write') && setsUp(a, 'write'),
    about: mark('Отменяет одну запись истории настройки: возвращает только то, что поменяла она, более поздние правки других мест остаются. Номер берите из ответа apply_config или из get_changes. Повторный вызов ничего не делает.'),
    input: z.strictObject({ history: z.number().int().positive().describe('Номер записи'), dry_run: dryRun }),
    async run(q, a) {
      const back = await a.sql.begin((tx) => undoDoc(tx, a.user, q.history)) as Awaited<ReturnType<typeof undoDoc>>;
      const [h] = await a.sql<{ source: string }[]>`select source from config_history where id = ${q.history}`;
      // Созданное собой агент убрать может: до него этого в системе не было. Чужое удаляет человек.
      const mine = h.source === 'agent';
      const options = { deny: limitsOf(a).deny.filter((d) => d !== 'remove' || !mine), soft: true, notes: back.notes, rows: back.rows };
      const r = await planConfig(a.app, a.user, back.doc, options);
      const page = link(`/settings/config/history`);
      const why = forHuman(a, r, false);
      if (why || r.plan.problems.some((p) => !p.path)) throw new AppError(403, 'human', tr('{why}. Дайте человеку ссылку на эту запись, кнопка «Вернуть как было» там же: {url}', { why: why ?? r.plan.problems.find((p) => !p.path)!.text, url: page }));
      if (r.plan.problems.length) throw problemsError(r.plan, tr('Вернуть не получилось'));
      if (q.dry_run) return data({ dry_run: true, ...shown(r) });
      const done = await applyConfig(a.app, a.user, back.doc, { ...options, stamp: r.plan.stamp, source: 'undo', label: `${back.label} (${a.caller.via.name})`, undoOf: q.history });
      await note(a.sql, a, 'undo_config', { history: done.historyId, undone: q.history });
      return data({ history: done.historyId, ...shown(done), ...(done.returned ? { values_returned: done.returned } : {}) }, tr('Возвращено'));
    },
  }),
  tool({
    name: 'get_changes', title: mark('Что изменилось'), hints: { reads: true, again: true }, when: (a) => setsUp(a, 'read'),
    about: mark('История устройства системы, свежее сверху: когда, что поменяли и чем (руками, файлом, агентом). Отвечает на вопрос «что изменилось» и даёт номер для undo_config. Имён людей здесь нет.'),
    input: z.strictObject({ limit: z.number().int().min(1).max(50).default(15).describe('Сколько записей'), before: z.number().int().optional().describe('Для следующей страницы: id последней показанной записи') }),
    async run(q, a) {
      const { items, more } = await listHistory(a.sql, a.user, q);
      return items.length ? data({ items: items.map(historyView), next: more ? items.at(-1)!.id : null }) : say(tr('Изменений пока нет'));
    },
  }),
];
