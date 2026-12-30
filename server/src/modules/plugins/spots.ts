// Кнопки, панели и страницы модулей: где их показать, кому они открыты и что происходит при нажатии.
// Кнопка и функция страницы работают с правами модуля, поэтому сначала проверяется, что сам объект открыт тому, кто нажал.
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { coverValue, isCovered, isEmpty, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { say, type FrameInfo, type PageAnswer, type PluginButton, type PluginPanel, type Spots, type Subject } from '@crm/shared/plugin';
import { baseGrant, can, sectionVisible } from '@crm/shared/rights';
import { blocksOf } from '@crm/shared/section';
import { config } from '../../config.ts';
import type { SessionUser } from '../../core/access.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { tooOften } from '../../core/bus.ts';
import { runInside } from '../../core/inside.ts';
import type { OperationContext } from '../../core/operations.ts';
import type { Db, Sql } from '../../db.ts';
import { toOutput, toStored } from '../api/names.ts';
import { openBase, openRow, type Sight } from '../bases/common.ts';
import { requestSight } from '../engine/read.ts';
import { readAnswer } from './blocks.ts';
import { callAs } from './host.ts';
import { asViewer, reachOf } from './rights.ts';
import { execute, note, type Work } from './runner.ts';
import { panelUrl } from './schema.ts';
import { needPlugin, plugin, plugins, type Live } from './store.ts';
import { giveTicket, openTicket } from './ticket.ts';

const uuid = z.guid('Не найдено');
export const subjectBody = z.object({ kind: z.enum(['row', 'request', 'section', 'form']), id: uuid.nullable().default(null), baseId: uuid.nullable().default(null) });

export function needOn(code: string): Live {
  const p = needPlugin(code);
  if (p.state !== 'on') throw bad(tr('Модуль «{name}» выключен', { name: p.name }));
  return p;
}

export async function listSpots(db: Db, u: SessionUser): Promise<Spots> {
  const out: Spots = { buttons: [], panels: [] };
  const live = plugins().filter((p) => p.state === 'on' && (p.file.buttons.length || p.file.panels.length));
  if (!live.length) return out;
  const seen = (list: string[] | null) => (list === null ? null : list.filter((id) => baseGrant(u.access, id).view !== 'none'));
  const kinds = live.some((p) => [...p.file.buttons, ...p.file.panels].some((x) => x.place === 'request')) ? new Map((await db<{ id: string; kind_id: string }[]>`select id, kind_id from processes`).map((x) => [x.id, x.kind_id])) : new Map<string, string>();
  // Заявку видит и тот, у кого в ней задача, поэтому здесь отбрасывать по праву на процесс нельзя: решит сама заявка.
  const known = (list: string[] | null) => (list === null ? null : list.filter((id) => kinds.has(id)));
  for (const p of live) {
    for (const b of p.file.buttons) {
      const bases = b.place === 'request' ? null : seen(reachOf(p, 'bases', b.bases));
      const processes = b.place === 'request' ? known(reachOf(p, 'processes', b.processes)) : null;
      if (bases?.length === 0 || processes?.length === 0) continue;
      out.buttons.push({ module: p.code, moduleName: p.name, id: b.id, name: say(b.name), icon: b.icon, place: b.place, bases, processes, confirm: b.confirm ? say(b.confirm) : null });
    }
    for (const x of p.file.panels) {
      const bases = x.place === 'row' ? seen(reachOf(p, 'bases', x.bases)) : null;
      const processes = x.place === 'request' ? known(reachOf(p, 'processes', x.processes)) : null;
      // Страницу раздела видит тот, кому открыт раздел. Полный список нужен только тому, кто собирает разделы.
      if (bases?.length === 0 || processes?.length === 0 || (x.place === 'section' && !can(u.access, 'sections'))) continue;
      out.panels.push({ module: p.code, moduleName: p.name, id: x.id, name: say(x.name), place: x.place, bases, processes, kind: kindOf(x), height: x.height });
    }
  }
  return out;
}
export const kindOf = (x: PluginPanel): 'blocks' | 'html' | 'url' => ('blocks' in x.view ? 'blocks' : 'html' in x.view ? 'html' : 'url');

const elsewhere = () => bad(tr('Здесь эта часть модуля не работает'));
/** Объект на экране: открыт ли он этому человеку и входит ли в то, что модулю разрешили. Возвращает базу, если она есть. */
async function needSubject(db: Db, u: SessionUser, p: Live, spot: Pick<PluginButton | PluginPanel, 'id' | 'place' | 'bases' | 'processes'>, s: Subject): Promise<{ subject: Subject; sight: Sight | null }> {
  if (s.kind !== spot.place) throw elsewhere();
  if (s.kind === 'request') {
    const [r] = s.id && (await requestSight(db, u, s.id)) ? await db<{ process_id: string }[]>`select process_id from requests where id = ${s.id}` : [];
    if (!r) throw missing('Такой заявки нет или она вам недоступна');
    const list = reachOf(p, 'processes', spot.processes);
    if (list && !list.includes(r.process_id)) throw elsewhere();
    return { subject: { kind: 'request', id: s.id }, sight: null };
  }
  if (s.kind === 'section') {
    const [x] = s.id && sectionVisible(u.access, s.id) ? await db<{ layout: unknown }[]>`select layout from sections where id = ${s.id} and archived_at is null` : [];
    const shown = blocksOf(x?.layout).some((b) => b.kind === 'module' && b.module === p.code && b.panel === spot.id);
    // Тот, кто собирает раздел, смотрит страницу до сохранения.
    if (!shown && !can(u.access, 'sections')) throw missing('Такой страницы нет или она вам недоступна');
    return { subject: { kind: 'section', id: s.id }, sight: null };
  }
  const sight = s.id ? await openRow(db, u, s.id, s.kind === 'form' ? 'edit' : 'view') : s.kind === 'form' && s.baseId ? await openBase(db, u, s.baseId, 'create') : null;
  if (!sight) throw elsewhere();
  const list = reachOf(p, 'bases', spot.bases);
  if (list && !list.includes(sight.base.id)) throw elsewhere();
  return { subject: { kind: s.kind, id: s.id, baseId: sight.base.id }, sight };
}

/** Разбор значений формы пользуется теми же помощниками, что операции API, но с правами смотрящего. */
function contextOf(app: FastifyInstance, u: SessionUser, p: Live): OperationContext {
  const { rights } = asViewer(p, u);
  const call: OperationContext['call'] = async (method, url, body) => {
    const r = await runInside({ tx: null, userId: u.id, user: u }, () => app.inject({ method, url: `/api${url}`, headers: { 'x-crm': '1' }, ...(body === undefined ? {} : { payload: body as object }) }));
    if (r.statusCode >= 400) throw new AppError(r.statusCode, r.json().error?.code ?? 'bad', r.json().error?.message ?? tr('Не получилось'));
    return r.json();
  };
  return { app, sql: app.sql, user: u, caller: asViewer(p, u), rights, call, whole: call, may: () => true, need: () => {}, effect: () => {}, foreign: () => {}, undo: () => {} };
}

/** Столько нажатий и страниц одного модуля обрабатывается сразу. Лишнее отклоняется до первого запроса к базе: тысяча нажатий не должна мешать остальным. */
const ROOM = 25;
const inside = new Map<string, number>();
async function admitted<T>(p: Live, work: () => Promise<T>): Promise<T> {
  const n = inside.get(p.id) ?? 0;
  if (n >= ROOM) throw new AppError(503, 'busy', tr('Модуль «{name}» сейчас занят. Повторите через минуту', { name: p.name }));
  inside.set(p.id, n + 1);
  try {
    return await work();
  } finally {
    const left = inside.get(p.id)! - 1;
    if (left) inside.set(p.id, left);
    else inside.delete(p.id);
  }
}

export const pressButton = (app: FastifyInstance, u: SessionUser, p: Live, id: string, s: Subject, values: RowData): Promise<PageAnswer> => admitted(p, () => press(app, u, p, id, s, values));
async function press(app: FastifyInstance, u: SessionUser, p: Live, id: string, s: Subject, values: RowData): Promise<PageAnswer> {
  const b = p.file.buttons.find((x) => x.id === id);
  if (!b) throw missing('Такой кнопки у модуля больше нет');
  const sql: Sql = app.sql;
  const { subject, sight } = await needSubject(sql, u, p, b, s);
  const ctx = contextOf(app, u, p);
  let shown: Record<string, unknown> = {};
  if (b.place === 'form' && sight) {
    // Код получает значения формы под id полей. Скрытое и личное, если права на него нет, к модулю не попадает.
    const open = sight.fields.filter((f) => !isCovered(f));
    [shown] = await toOutput(ctx, open, [Object.fromEntries(open.filter((f) => !isEmpty(values[f.id])).map((f) => [f.id, coverValue(f, values[f.id])])) as RowData], { byId: true });
  }
  const work: Work = { kind: 'button', title: say(b.name), handler: b.run, user: u, input: { button: b.id, ...subject, ...(b.place === 'form' ? { values: shown } : {}) } as unknown as Json };
  const r = await execute(app, p, work);
  await note(sql, p, work, r);
  if (r.error) throw new AppError(422, 'module', r.error.own ? r.error.text : tr('Модуль «{name}» не справился: {text}', { name: p.name, text: r.error.text }));
  const answer = readAnswer(r.value);
  if (!answer.set) return answer;
  if (b.place !== 'form' || !sight) throw bad(tr('Модуль вернул значения полей, а кнопка стоит не в форме'));
  const stored = await toStored(ctx, sight.fields, answer.set);
  return { ...answer, set: Object.fromEntries(Object.entries(stored).filter(([k]) => sight.writable.has(k))) as Record<string, Json> };
}

const needPanel = (p: Live, id: string): PluginPanel => {
  const x = p.file.panels.find((y) => y.id === id);
  if (!x) throw missing('Такой страницы у модуля больше нет');
  return x;
};
/** Страница готовыми блоками: рисует её сама CRM. fn: нажали кнопку или отправили форму. */
export const openBlocks = (app: FastifyInstance, u: SessionUser, p: Live, id: string, s: Subject, act: { fn: string; data: Json } | null): Promise<PageAnswer> => admitted(p, async () => {
  const x = needPanel(p, id);
  const { subject } = await needSubject(app.sql, u, p, x, s);
  if (act ? !x.actions.includes(act.fn) : !('blocks' in x.view)) throw missing(tr('Функции «{name}» нет среди actions этой страницы', { name: act?.fn ?? '' }));
  return readAnswer(await runPage(app, u, p, x, subject, act), x);
});
async function runPage(app: FastifyInstance, u: SessionUser, p: Live, x: PluginPanel, subject: Subject, act: { fn: string; data: Json } | null): Promise<Json> {
  if (await tooOften(app.sql, `module-page:${p.id}:${u.id}`, 240)) throw new AppError(429, 'wait', 'Слишком много запросов. Подождите минуту и повторите');
  const work: Work = { kind: 'page', title: say(x.name), handler: { fn: act?.fn ?? (x.view as { blocks: string }).blocks }, user: u, input: { panel: x.id, ...subject, ...(act ? { data: act.data } : {}) } as unknown as Json };
  const r = await execute(app, p, work);
  await note(app.sql, p, work, r);
  if (r.error) throw new AppError(422, 'module', r.error.own ? r.error.text : tr('Модуль «{name}» не справился: {text}', { name: p.name, text: r.error.text }));
  return r.value;
}

// ——— Своя страница ———

/** Своей странице не нужен свой адрес, поэтому allow-same-origin здесь нет: куки, хранилище и содержимое CRM ей не видны. */
const CLOSED = 'allow-scripts allow-forms';
/** У страницы разработчика адрес свой, и он не совпадает с адресом CRM: это проверено при установке и ниже. */
const OUTER = 'allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads';
export async function openFrame(app: FastifyInstance, u: SessionUser, p: Live, id: string, s: Subject, o: { lang: string; host: string }): Promise<FrameInfo> {
  const x = needPanel(p, id);
  const { subject } = await needSubject(app.sql, u, p, x, s);
  const t = giveTicket(p, u, o.lang, x.id, subject);
  if ('html' in x.view) return { ...t, src: `/api/modules/page?ticket=${t.ticket}`, sandbox: CLOSED, origin: null };
  if (!('url' in x.view)) throw elsewhere();
  const url = new URL(panelUrl(p.file, x.view.url));
  if (url.host === o.host || url.host === new URL(config.publicUrl).host) throw bad('Страница модуля не может лежать на адресе самой CRM');
  url.searchParams.set('ticket', t.ticket);
  url.searchParams.set('crm', config.publicUrl);
  return { ...t, src: url.href, sandbox: OUTER, origin: url.origin };
}

export const CRM_PAGE_JS = readFileSync(new URL('./page/crm-page.js', import.meta.url), 'utf8');
const attr = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
/**
 * Страница никуда не отправит то, что ей показали: запросы запрещены, а уйти на чужой адрес не даёт внешняя рамка с frame-src 'none'.
 * Внутренняя рамка наследует эти запреты, потому что её содержимое лежит прямо здесь, в srcdoc.
 */
export const PAGE_POLICY = `sandbox ${CLOSED}; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; webrtc 'block'`;
export async function pageHtml(sql: Sql, ticket: string, theme: 'light' | 'dark'): Promise<string> {
  const t = await openTicket(sql, ticket);
  const x = needPanel(t.plugin, t.panel);
  if (!('html' in x.view)) throw missing('Такой страницы у модуля больше нет');
  const lib = `<script>window.__crmDepth=2;window.__crmOrigin='*';${CRM_PAGE_JS.replaceAll('</script', '<\\/script')}</script>`;
  // Без темы рамка до загрузки страницы была бы белой и на тёмном экране.
  const root = `<!doctype html><html style="color-scheme:${theme}"><meta charset="utf-8">`;
  const inner = `${root}<meta name="viewport" content="width=device-width">${lib}${t.plugin.file.pages[x.view.html]}`;
  return `${root}<title>${attr(say(x.name))}</title><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="${CLOSED}" srcdoc="${attr(inner)}"></iframe>`;
}

export const askBody = z.object({ ticket: z.string().max(4000), call: z.string().max(100).optional(), run: z.string().max(60).optional(), input: z.json().default({}) });
/** Просьба страницы. call: операция, на которую право есть и у смотрящего, и у модуля. run: функция модуля из actions этой страницы. */
export async function askFrom(app: FastifyInstance, b: z.output<typeof askBody>): Promise<{ value: Json }> {
  const t = await openTicket(app.sql, b.ticket);
  const x = needPanel(t.plugin, t.panel);
  if (b.run !== undefined) {
    if (!x.actions.includes(b.run)) throw missing(tr('Функции «{name}» нет среди actions этой страницы', { name: b.run }));
    // Объект могли закрыть человеку, пока страница открыта.
    const { subject } = await needSubject(app.sql, t.viewer, t.plugin, x, t.subject);
    return { value: await runPage(app, t.viewer, t.plugin, x, subject, { fn: b.run, data: b.input as Json }) };
  }
  if (b.call === undefined) throw bad(tr('Укажите call или run'));
  if (await tooOften(app.sql, `module-page:${t.plugin.id}:${t.viewer.id}`, 240)) throw new AppError(429, 'wait', 'Слишком много запросов. Подождите минуту и повторите');
  return { value: await callAs(app, asViewer(t.plugin, t.viewer), b.call, b.input) };
}

/** Блок раздела: какая страница и какой высоты. null: модуля нет или он выключен, и блока на экране нет. */
export function sectionPanel(code: string, id: string): { name: string; kind: 'blocks' | 'html' | 'url'; height: number } | null {
  const p = plugin(code);
  const x = p?.state === 'on' ? p.file.panels.find((y) => y.id === id && y.place === 'section') : undefined;
  return x ? { name: say(x.name), kind: kindOf(x), height: x.height } : null;
}
