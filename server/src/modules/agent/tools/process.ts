// Процессы: прочитать, создать, дополнить, прогнать вхолостую, опубликовать.
import { z } from 'zod';
import { PROCESS_GROUPS } from '@crm/shared/config/catalog';
import { isObj, same, type Obj } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import type { ProcessDef, Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { cellShow, ruled, SHOWN, tellSight, viewerName, viewersOf } from '@crm/shared/sight';
import { doubtOf } from '@crm/shared/sight-check';
import { allSteps, branchesOf, editStep, insertStep, locate, moveStep, removeStep, type InsertPoint } from '@crm/shared/tree';
import { loadChoices } from '../../../core/choices.ts';
import { AppError, bad, conflict } from '../../../core/errors.ts';
import { getOperation, narrow, scopesOf } from '../../../core/operations.ts';
import type { Db } from '../../../db.ts';
import { catalogAnswers, catalogAsk, catalogFound, catalogNeed, catalogOne } from '../../api/ops/catalog.ts';
import { planCatalog, readyFor } from '../../config/catalog.ts';
import { applyConfig, openNames, planConfig, readContext } from '../../config/engine.ts';
import { mapDef, restoreHidden } from '../../config/def-map.ts';
import { stepText } from '../../config/def-text.ts';
import { slug, type Names } from '../../config/names.ts';
import { defWorld } from '../../config/parts/processes.ts';
import { getPart } from '../../config/registry.ts';
import { choose } from '../../api/names.ts';
import { fromStrangers } from '../../api/ops/strangers.ts';
import { codeIssues, pinCalculators } from '../../processes/code.ts';
import { loadWorld } from '../../processes/world.ts';
import { asks, builds, changesOf, data, has, limitsOf, link, note, opened, problemsError, readForeign, tool, warningsOf, whyAsked, type Agent, type Reply, type Tool } from '../common.ts';
import { Friendly } from '../friendly.ts';
import { simulate, type Answer } from '../simulate.ts';

interface Opened {
  id: string;
  key: string;
  name: string;
  about: string;
  kind: string;
  block: boolean;
  rev: number;
  published: number | null;
  /** Черновик отличается от работающей версии. */
  changed: boolean;
  draft: ProcessDef;
  /** Работающая версия. */
  live: ProcessDef | null;
  /** То же описание, как его пишет агент: адреса и ключи вместо id. */
  def: ProcessDef;
  names: Names;
}
const idOf = (names: Names) => (ref: string): string | null => {
  const [part, key] = ref.split('.');
  const known = names.byKey(part, key ?? '');
  return known && !known.archived ? known.id : null;
};
/** Процессы, которые этот человек может менять. */
export async function mine(db: Db, a: Agent, names: Names): Promise<{ id: string; key: string; name: string }[]> {
  const seen = new Set(await getPart('processes')!.visible!(readContext(db, names), a.user));
  return names.live('processes').filter((p) => seen.has(p.key));
}
async function open(a: Agent, wanted: string): Promise<Opened> {
  return a.sql.begin(async (tx) => {
    const names = await openNames(tx);
    const p = choose(await mine(tx, a, names), wanted.replace(/^processes\./, ''), tr('Процесса «{name}» нет, или менять его нельзя', { name: wanted }));
    const [r] = await tx`select p.*, v.def as live, v.def is null or v.def <> p.draft or v.name <> p.name as changed from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.id = ${p.id}`;
    return {
      id: p.id, key: p.key, name: r.name, about: r.about, kind: `kinds.${names.key('kinds', r.kind_id)}`, block: r.is_block, rev: r.draft_rev, published: r.published, changed: r.changed, draft: r.draft, live: r.live,
      def: mapDef(r.draft, await defWorld(tx, names, 'doc', (id) => id)), names,
    };
  }) as Promise<Opened>;
}

interface Remark {
  step: string;
  text: string;
  /** Публиковать это не мешает. */
  warning?: true;
}
/** Те же замечания, которые конструктор показывает человеку. */
async function review(a: Agent, def: ProcessDef, p?: Pick<Opened, 'id' | 'draft'>): Promise<{ system: ProcessDef; issues: Remark[] }> {
  return a.sql.begin(async (tx) => {
    const names = await openNames(tx);
    const system = restoreHidden(mapDef(def, await defWorld(tx, names, 'system', idOf(names))), p?.draft ?? null).def;
    const world = await loadWorld(tx, a.user.access, p?.id);
    const checked = checkDef(await pinCalculators(tx, system), world);
    const all = [...checked.issues, ...(await codeIssues(checked.def, world.live ?? null))];
    return { system, issues: all.map((i): Remark => ({ step: i.stepId, text: tr(i.text), ...(i.warn ? { warning: true as const } : {}) })) };
  }) as Promise<{ system: ProcessDef; issues: Remark[] }>;
}
/** Запросы, которых в работающей версии ещё нет. Через них данные уходят за пределы CRM. */
function sendsOut(p: Pick<Opened, 'draft' | 'live'>): string[] {
  const calls = (def: ProcessDef | null) => allSteps(def?.steps ?? []).flatMap((s) => (s.kind === 'http' ? [{ url: s.url, text: JSON.stringify([s.method, s.url, s.headers, s.body, s.secret]) }]
    : s.kind === 'tool' ? [{ url: tr('инструмент «{name}»', { name: s.tool }), text: JSON.stringify([s.connectionId, s.tool, s.inputs]) }]
    : s.kind === 'mail' ? [{ url: tr('письмо «{subject}»', { subject: s.subject.slice(0, 80) }), text: JSON.stringify([s.mailboxId, s.to, s.subject, s.text, s.files, s.reveal]) }]
    : s.kind === 'paper' && s.consent ? [{ url: tr('согласие клиента с документом'), text: JSON.stringify([s.paperId, s.consent]) }]
    : s.kind === 'ai' ? [{ url: tr('поставщик ИИ'), text: JSON.stringify([s.task, s.give, s.talk]) }] : []));
  const known = new Set(calls(p.live).map((x) => x.text));
  return calls(p.draft).filter((x) => !known.has(x.text)).map((x) => x.url);
}
const url = (id: string) => link(`/processes/${id}`);
const titles = (def: ProcessDef, names: Names) => {
  const name = (ref: string) => tr('«{name}»', { name: names.byKey(ref.split('.')[0], ref.split('.')[1] ?? '')?.name ?? ref });
  const steps = new Map(allSteps(def.steps).map((s) => [s.id, stepText(s, name)]));
  return (id: string) => steps.get(id) ?? (id === 'start' ? tr('Форма запуска') : id);
};
const next = (a: Agent, issues: Remark[]): string => {
  if (issues.some((i) => !i.warning)) return tr('Исправьте замечания через update_process и проверьте прогоном simulate_process');
  return has(a, 'publish') ? tr('Замечаний нет. Прогоните simulate_process и публикуйте publish_process') : tr('Замечаний нет. Прогоните simulate_process, затем дайте человеку ссылку: публикует он сам кнопкой «Опубликовать»');
};

/** Одна запись настройки: сравнить, убедиться, что описание не успели поменять, применить. */
async function save(a: Agent, name: string, doc: Obj, o: { dry: boolean; key: string; base?: ProcessDef; publish?: boolean }): Promise<{ changes: ReturnType<typeof changesOf>; warnings: ReturnType<typeof warningsOf>; history: number | null }> {
  const options = { ...limitsOf(a), publish: o.publish ? [`processes.${o.key}`] : false };
  const { plan, before } = await planConfig(a.app, a.user, doc, options);
  const was = (before.processes as Record<string, { def: ProcessDef }> | undefined)?.[o.key];
  if (o.base && was && !same(was.def, o.base)) throw stale();
  if (plan.problems.length) throw problemsError(plan);
  const shown = { changes: changesOf(plan.changes), warnings: warningsOf(plan.warnings) };
  if (o.dry || !plan.changes.length) return { ...shown, history: null };
  const done = await applyConfig(a.app, a.user, doc, { ...options, stamp: plan.stamp, source: 'agent', label: a.caller.via.name });
  await note(a.sql, a, name, { history: done.historyId, process: o.key });
  return { ...shown, history: done.historyId };
}
const stale = (rev?: number) => conflict(rev === undefined
  ? tr('Процесс изменил человек, пока вы работали. Прочитайте его снова через get_process, внесите свои правки в новое описание и повторите')
  : tr('Процесс изменил человек после того, как вы его прочитали: сейчас rev {n}. Прочитайте его снова через get_process, внесите свои правки в новое описание и повторите. Чужие правки не затирайте', { n: String(rev) }));

// ——— Правки ———

const where = {
  after: z.string().optional().describe('id шага, после которого поставить'),
  before: z.string().optional().describe('id шага, перед которым поставить'),
  branch: z.string().optional().describe('id ветки, в конец которой поставить. Без after, before и branch: в конец процесса'),
};
const edits = z.array(z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('add'), step: z.record(z.string(), z.unknown()).describe('Новый шаг целиком'), ...where }),
  z.strictObject({ do: z.literal('set'), step: z.string().describe('id шага'), values: z.record(z.string(), z.unknown()).describe('Только те свойства шага, которые меняются') }),
  z.strictObject({ do: z.literal('move'), step: z.string().describe('id шага'), ...where }),
  z.strictObject({ do: z.literal('remove'), step: z.string().describe('id шага. Вместе с ним уйдут шаги внутри его веток') }),
  z.strictObject({ do: z.literal('process'), values: z.record(z.string(), z.unknown()).describe('Свойства самого процесса: start, form, title, teams, guide') }),
])).min(1).max(100);
type Edit = z.output<typeof edits>[number];

/** Правки идут по очереди: следующая видит то, что сделала прошлая. */
function apply(def: ProcessDef, list: Edit[]): Obj {
  let out: ProcessDef = structuredClone(def);
  const errors: Record<string, string> = {};
  const known = (id: string, at: string): boolean => {
    if (locate(out.steps, id)) return true;
    errors[at] = tr('Шага «{id}» нет. Есть: {list}', { id, list: allSteps(out.steps).map((s) => s.id).join(', ') || '—' });
    return false;
  };
  const point = (e: { after?: string; before?: string; branch?: string }, at: string): InsertPoint | null => {
    const id = e.after ?? e.before;
    if (id !== undefined) {
      if (!known(id, `${at}.${e.after !== undefined ? 'after' : 'before'}`)) return null;
      const p = locate(out.steps, id)!;
      return { branch: p.branch, index: p.index + (e.after !== undefined ? 1 : 0) };
    }
    if (e.branch === undefined) return { branch: null, index: out.steps.length };
    const branch = allSteps(out.steps).flatMap((s) => [...branchesOf(s)]).find((b) => b.id === e.branch);
    if (branch) return { branch: branch.id, index: branch.steps.length };
    errors[`${at}.branch`] = tr('Ветки «{id}» нет', { id: e.branch });
    return null;
  };
  list.forEach((e, i) => {
    const at = `edits[${i}]`;
    if (e.do === 'process') out = { ...out, ...e.values } as ProcessDef;
    else if (e.do === 'add') {
      const to = point(e, at);
      if (to) out = { ...out, steps: insertStep(out.steps, e.step as unknown as Step, to) };
    } else if (known(e.step, `${at}.step`)) {
      if (e.do === 'set') out = { ...out, steps: editStep(out.steps, e.step, (s) => ({ ...s, ...e.values, id: s.id }) as Step) };
      if (e.do === 'remove') out = { ...out, steps: removeStep(out.steps, e.step) };
      if (e.do === 'move') {
        const to = point(e, at);
        if (to) out = { ...out, steps: moveStep(out.steps, e.step, to) };
      }
    }
  });
  if (Object.keys(errors).length) throw new AppError(400, 'bad', tr('Правки не подошли, ничего не изменено'), errors);
  return out as unknown as Obj;
}

// ——— Инструменты ———

const which = z.string().min(1).max(200).describe('Процесс: название, ключ или id');
const dryRun = z.boolean().default(false).describe('true: только показать, что изменится, и ничего не записывать');
const definition = z.record(z.string(), z.unknown()).describe('Порядок работы: { start, form, title, steps }. Названия вместо id подходят, пропущенное получит значения по умолчанию. Как пишется, рассказывает get_guide: темы steps, values, executors, examples');

export const processTools: Tool[] = [
  tool({
    name: 'get_process', title: mark('Прочитать процесс'), hints: { reads: true, again: true }, when: (a) => builds(a, 'read') || a.user.access.roles.some((r) => r.admin),
    about: mark('Одно описание процесса целиком: запуск, форма, шаги, номер правки rev и замечания проверки. Вызывайте перед каждой правкой: человек мог поменять процесс в конструкторе.'),
    input: z.strictObject({ process: which }),
    async run(q, a) {
      const p = await open(a, q.process);
      const { issues } = await review(a, p.def, p);
      return data({ key: p.key, name: p.name, about: p.about, kind: p.kind, ...(p.block ? { block: true } : {}), rev: p.rev, working_version: p.published, draft_differs: p.published !== null && p.changed, url: url(p.id), issues, def: p.def });
    },
  }),
  tool({
    name: 'who_sees', title: mark('Кто увидит поле'), hints: { reads: true, again: true }, when: (a) => builds(a, 'read') || a.user.access.roles.some((r) => r.admin),
    about: mark('Кто что видит в заявке: по каждому полю процесса, что увидит каждый участник, кто откроет закрытое и что будет со значением после закрытия. Вызывайте, когда спрашивают «кто увидит это поле», и после каждой правки see или view.'),
    input: z.strictObject({ process: which, field: z.string().max(200).optional().describe('Название или id поля. Нет: все поля') }),
    async run(q, a) {
      const p = await open(a, q.process);
      const world = await loadWorld(a.sql, a.user.access, p.id);
      const name = (part: string) => (id: string) => { const key = p.names.key(part, id); return (key && p.names.byKey(part, key)?.name) || tr('удалено'); };
      const title = titles(p.def, p.names);
      const names = { role: name('roles'), step: (s: Step) => title(s.id) };
      const { fields, taken } = ruled(p.draft);
      const low = q.field?.trim().toLowerCase();
      const list = fields.filter((f) => !low || f.id === q.field || f.name.toLowerCase() === low);
      if (!list.length) throw new AppError(404, 'missing', tr('Поля «{name}» в процессе нет. Есть: {list}', { name: q.field ?? '', list: fields.map((f) => f.name).join(', ') || '—' }));
      const columns = viewersOf(p.draft, names, { client: !!world.sight?.client });
      const choices = await loadChoices(a.sql);
      return data({
        key: p.key, url: `${url(p.id)}?view=sight`, working_version_differs: p.changed,
        fields: list.map((f) => {
          const doubt = doubtOf(p.draft, f, world.sight);
          return {
            id: f.id, name: f.name, type: f.type, ...(f.see ? { rule: tellSight(f.see, (who) => viewerName(who, p.draft, names)) } : { rule: tr('Правила нет: видят все, кому открыта заявка') }), ...(taken.has(f.id) ? { taken_from: taken.get(f.id)!.map((id) => fields.find((x) => x.id === id)?.name ?? id) } : {}),
            ...(f.personal ? { personal: choices.sightPersonal === 'both' ? tr('Ещё нужно право роли «Видеть личные данные»') : tr('Личное, но решает правило процесса') } : {}),
            sees: Object.fromEntries(columns.map((c) => [c.name, tr(SHOWN[cellShow(f, c.id, p.draft, { personal: true, personalBy: choices.sightPersonal, openWho: choices.sightOpenWho, openHow: choices.sightOpenHow })])])),
            admin: tr('Администратор видит всё, закрытое открывает кнопкой с записью в журнал'), ...(doubt ? { warning: doubt } : {}),
          };
        }),
      });
    },
  }),
  tool({
    name: 'process_catalog', title: mark('Каталог процессов'), hints: { reads: true, again: true }, when: (a) => builds(a, 'read'),
    about: mark('Готовые процессы: согласование платежа, заявка на отпуск, новая заявка с сайта и другие. Вызывайте первым, когда просят «сделай процесс для…»: готовый проще поправить, чем собрать новый. Без process: список с поиском. С process: шаги словами и что ему нужно из этой системы. Похожее уже подставлено, другое можно ответить в use и fields, а свои пороги и сроки в numbers.'),
    input: z.strictObject({ search: z.string().max(200).optional().describe('Обычные слова: отпуск, оплата, склад'), process: z.string().max(200).optional().describe('id или название из списка'), ...catalogAnswers }),
    async run({ search, process, ...answers }, a) {
      if (!process) return data({ items: catalogFound(search).map((x) => ({ id: x.id, name: x.name, group: PROCESS_GROUPS[x.group].name, about: x.about, start: x.start })) }, tr('Подробно о процессе: process_catalog с process'));
      const item = catalogOne(process);
      const x = await planCatalog(a.app, a.user, item.id, answers, limitsOf(a));
      const problems = x.plan.problems.map((p) => p.text);
      return data({
        id: item.id, name: x.name, about: item.about, start: x.item.start, steps: x.item.steps.map((s) => `${'  '.repeat(s.level)}${s.text}`), needs: x.needs.map(catalogNeed), asks: x.asks.map(catalogAsk), starts: x.start, blanks: x.blanks, notes: x.notes, todo: x.todo, problems,
      }, problems.length ? tr('Создать пока нельзя, причины в problems. Поправьте ответы в use и fields и посмотрите ещё раз') : tr('Создать черновик: create_from_catalog с тем же process, numbers, use, fields, open и start. Об одном и том же, но по-разному названном, и о том, кому открыть процесс, спросите человека'));
    },
  }),
  tool({
    name: 'create_from_catalog', title: mark('Создать процесс из каталога'), hints: {}, when: (a) => builds(a, 'write'),
    about: mark('Создаёт черновик готового процесса вместе с тем, чего не хватало: базой, полями, ролью, статьёй. Одной записью в истории, которую возвращает undo_config. Сначала посмотрите process_catalog с тем же process: там видно, что подставится. Дальше черновик меняют через update_process.'),
    input: z.strictObject({ process: z.string().min(1).max(200).describe('id или название из process_catalog'), ...catalogAnswers, dry_run: dryRun }),
    async run({ process, dry_run: dry, ...answers }, a) {
      const x = await readyFor(a.sql, a.user, catalogOne(process).id, answers);
      const r = await save(a, 'create_from_catalog', x.doc as unknown as Obj, { dry, key: x.key });
      if (dry) return data({ dry_run: true, ...r, blanks: x.blanks, notes: x.notes, todo: x.todo });
      const p = await open(a, x.key);
      const { issues } = await review(a, p.def, p);
      return data({ key: x.key, name: x.name, rev: p.rev, url: url(p.id), history: r.history, changes: r.changes, warnings: r.warnings, blanks: x.blanks, notes: x.notes, todo: x.todo, issues }, next(a, issues));
    },
  }),
  tool({
    name: 'create_process', title: mark('Создать процесс'), hints: { again: true }, when: (a) => builds(a, 'write'),
    about: mark('Создаёт черновик нового процесса по описанию. Работать он начнёт только после публикации. Возвращает ключ, rev, ссылку на конструктор и список замечаний: исправьте их через update_process. Если процесс с таким названием уже есть, ничего не создаёт.'),
    input: z.strictObject({
      name: z.string().trim().min(1).max(120).describe('Название'), about: z.string().max(2000).default('').describe('Для чего он'), kind: z.string().min(1).max(120).describe('Вид процессов: название или ключ, например «Продажи». Нового вида ещё нет: укажите new_kind: true'),
      new_kind: z.boolean().default(false).describe('Создать вид с таким названием, если его нет'), icon: z.string().max(40).default('workflow').describe('Значок из набора lucide'), block: z.boolean().default(false).describe('Свой блок: готовый кусок для других процессов'), def: definition, dry_run: dryRun,
    }),
    async run(q, a) {
      const f = await Friendly.open(a.sql);
      const same = f.things('processes').find((p) => p.name.trim().toLowerCase() === q.name.toLowerCase());
      if (same) throw conflict(tr('Процесс «{name}» уже есть, его ключ {key}. Дополните его через update_process или выберите другое название', { name: q.name, key: same.key }));
      const kinds = f.things('kinds');
      const found = kinds.find((k) => k.key === q.kind.replace(/^kinds\./, '') || k.name.trim().toLowerCase() === q.kind.trim().toLowerCase());
      const free = (list: { key: string }[], text: string) => {
        const root = slug(text);
        let key = root;
        for (let n = 2; list.some((x) => x.key === key); n++) key = `${root}_${n}`;
        return key;
      };
      const kindKey = found?.key ?? free(kinds, q.kind);
      const kind = found || q.new_kind ? `kinds.${kindKey}` : f.find('kinds', q.kind, 'kind');
      const def = f.process(q.def);
      f.trouble.end(tr('Процесс не создан. Исправьте описание'));
      const key = free(f.things('processes'), q.name);
      const doc = { version: 1, parts: { ...(found || !q.new_kind ? {} : { kinds: { [kindKey]: { name: q.kind } } }), processes: { [key]: { name: q.name, about: q.about, icon: q.icon, kind, block: q.block, def } } } };
      const r = await save(a, 'create_process', doc, { dry: q.dry_run, key });
      if (q.dry_run) return data({ dry_run: true, ...r, issues: (await review(a, def)).issues });
      const p = await open(a, key);
      const { issues } = await review(a, p.def, p);
      return data({ key, rev: p.rev, url: url(p.id), history: r.history, warnings: r.warnings, issues, steps: allSteps(p.def.steps).map((s) => s.id) }, next(a, issues));
    },
  }),
  tool({
    name: 'update_process', title: mark('Изменить процесс'), hints: { destroys: true, again: true }, when: (a) => builds(a, 'write'),
    about: mark('Меняет черновик процесса: либо edits (отдельные правки, удобнее для готового процесса), либо def целиком. Нужен rev из get_process: если за это время процесс изменил человек, правка не запишется, а вы прочитаете новое описание. Работающая версия не меняется до публикации. Возвращает новый rev и замечания.'),
    input: z.strictObject({
      process: which, rev: z.number().int().describe('Номер правки из get_process'), def: definition.optional(), edits: edits.optional().describe('Правки по порядку: add новый шаг, set свойства шага, move перенести, remove убрать, process свойства самого процесса'),
      name: z.string().trim().min(1).max(120).optional().describe('Новое название'), about: z.string().max(2000).optional().describe('Новое описание'), kind: z.string().max(120).optional().describe('Перенести в другой вид'), dry_run: dryRun,
    }),
    async run(q, a) {
      if (q.def && q.edits) throw bad(tr('Пришлите что-то одно: def целиком или edits'));
      const p = await open(a, q.process);
      if (p.rev !== q.rev) throw stale(p.rev);
      const f = await Friendly.open(a.sql);
      const def = q.def || q.edits ? f.process(q.def ?? apply(p.def, q.edits!)) : undefined;
      const kind = q.kind === undefined ? undefined : f.find('kinds', q.kind, 'kind');
      f.trouble.end(tr('Процесс не изменён. Исправьте описание'));
      const patch = { ...(q.name ? { name: q.name } : {}), ...(q.about === undefined ? {} : { about: q.about }), ...(kind ? { kind } : {}), ...(def ? { def } : {}) };
      if (!Object.keys(patch).length) throw bad(tr('Не сказано, что менять: пришлите edits, def, name, about или kind'));
      const r = await save(a, 'update_process', { version: 1, parts: { processes: { [p.key]: patch } } }, { dry: q.dry_run, key: p.key, base: p.def });
      if (q.dry_run) return data({ dry_run: true, ...r, issues: (await review(a, def ?? p.def, p)).issues });
      const now = await open(a, p.key);
      const { issues } = await review(a, now.def, now);
      return data({ rev: now.rev, changes: r.changes, warnings: r.warnings, history: r.history, url: url(p.id), issues }, next(a, issues));
    },
  }),
  tool({
    name: 'simulate_process', title: mark('Прогнать вхолостую'), hints: { reads: true, again: true }, when: (a) => builds(a, 'read'),
    about: mark('Проводит выдуманную заявку по процессу от запуска до конца, ничего не записывая. Возвращает путь по шагам, чем кончилось, какие шаги не пройдены и какие значения пришлось придумать. Если в поле можно выбрать не любую строку, сверяет условие с той строкой, id которой вы назвали; чего сверить не смог, перечислено в unchecked. Вызывайте после каждой сборки. Чтобы пройти отказ, возврат и другие ветки, повторите с answers.'),
    input: z.strictObject({
      process: which.optional(), def: definition.optional().describe('Описание, которое ещё не сохранено. Вместо process'),
      answers: z.record(z.string(), z.unknown()).default({}).describe('Ответы по id шага, для формы запуска start: { "start": { "values": { "Сумма": 5000 } }, "proverka": { "approve": false }, "uslovie": { "branch": "Да" } }. Если заявка приходит на шаг несколько раз, массив ответов по порядку. В поле типа link можно дать id строки: тогда прогон возьмёт её настоящие поля. Строка, с которой начинается процесс, в ответе start называется "@row"'),
    }),
    async run(q, a) {
      if (!q.process === !q.def) throw bad(tr('Укажите process или def'));
      const p = q.process ? await open(a, q.process) : null;
      let def = p?.def;
      if (!def) {
        const f = await Friendly.open(a.sql);
        def = f.process(q.def);
        f.trouble.end(tr('Прогнать нельзя. Исправьте описание'));
      }
      const { system, issues } = await review(a, def, p ?? undefined);
      const answers = Object.fromEntries(Object.entries(q.answers).map(([id, x]) => [id, x as Answer | Answer[]]));
      for (const [id, x] of Object.entries(answers)) {
        for (const one of Array.isArray(x) ? x : [x]) {
          if (!isObj(one)) throw bad(tr('Ответ шага «{id}» это объект: { values, approve, branch }', { id }));
          // Иначе прогон молча придумал бы значения сам, и агент проверил бы не ту ветку.
          const extra = Object.keys(one).filter((k) => !['values', 'approve', 'branch'].includes(k));
          if (extra.length) throw bad(tr('В ответе шага «{id}» лишнее: {list}. Значения полей пишутся внутри values: { "{id}": { "values": { "{first}": … } } }', { id, list: extra.join(', ').slice(0, 300), first: extra[0].slice(0, 100) }));
        }
      }
      const names = p?.names ?? (await a.sql.begin((tx) => openNames(tx)) as Names);
      // Строки прогон читает, только если этому подключению открыты сами базы.
      const rows = getOperation('rows.get');
      const read: string[] = [];
      const reader = rows && opened(a, rows) ? await narrow(a.sql, a.user, a.rights, scopesOf(rows)) : null;
      const walk = await simulate(a.sql, a.user, system, { answers, code: has(a, 'code'), processId: p?.id, title: titles(def, names), reader, read });
      if (read.length && (await fromStrangers(a.sql, { rows: read }))) await readForeign(a);
      return data({ ...walk, issues });
    },
  }),
  tool({
    name: 'publish_process', title: mark('Опубликовать процесс'), hints: { destroys: true, again: true }, when: (a) => builds(a, 'write') && has(a, 'publish'),
    about: mark('Делает черновик работающей версией: новые заявки пойдут по нему, начатые закончатся по старой. Сначала прогоните simulate_process. Нужен rev из get_process. Процесс с замечаниями не публикуется, а новый запрос в другой сервис публикует человек, если владелец не разрешил иначе.'),
    input: z.strictObject({ process: which, rev: z.number().int().describe('Номер правки из get_process'), dry_run: dryRun }),
    async run(q, a): Promise<Reply> {
      const p = await open(a, q.process);
      if (p.rev !== q.rev) throw stale(p.rev);
      if (p.published !== null && !p.changed) return data({ key: p.key, working_version: p.published, url: url(p.id) }, tr('Этот черновик уже работает, публиковать нечего'));
      const { issues } = await review(a, p.def, p);
      const wrong = issues.filter((i) => !i.warning);
      if (wrong.length) throw new AppError(422, 'issues', tr('Опубликовать пока нельзя: исправьте замечания'), Object.fromEntries(wrong.map((i, n) => [`${i.step}${wrong.findIndex((x) => x.step === i.step) === n ? '' : `#${n}`}`, i.text])));
      const out = sendsOut(p);
      if (out.length && !q.dry_run && asks(a, 'send')) throw new AppError(403, 'human', `${tr('Новая версия отправляет данные в другой сервис ({list}), поэтому публикует её человек. Дайте ему ссылку: {url}', { list: out.join(', '), url: url(p.id) })}${whyAsked(a, 'send')}`);
      const r = await save(a, 'publish_process', { version: 1, parts: { processes: { [p.key]: { published: true } } } }, { dry: q.dry_run, key: p.key, base: p.def, publish: true });
      const refused = r.warnings.find((w) => w.kind === 'note');
      if (refused && !r.warnings.some((w) => w.kind === 'publish')) throw new AppError(422, 'issues', refused.text);
      if (q.dry_run) return data({ dry_run: true, ...r });
      const now = await open(a, p.key);
      return data({ key: p.key, working_version: now.published, rev: now.rev, history: r.history, url: url(p.id) }, tr('Процесс работает'));
    },
  }),
];
