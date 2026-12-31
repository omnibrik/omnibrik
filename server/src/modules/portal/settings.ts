// Настройка кабинета клиента и сайта: хранение, проверка и всё, из чего её собирают на экране.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isMasked, type FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import {
  ASK_CONTACT, emptyPortal, FIRM_TALK, GOODS, LETTERS, newPortalProcess, PORTAL_WAYS, portalProblems, portalRisks, SHOWS, siteOrigin, STAFF_MAY, STAFF_NAMES, STATE_IDS, STATE_WORDS, WAY_IDS, type PortalProcess, type PortalSettings, type PortalWay, type PortalWorld, type PortalWorldProcess, type Show,
} from '@crm/shared/portal';
import type { ProcessDef, Step } from '@crm/shared/process';
import { KIND_NAME } from '@crm/shared/steps';
import { allSteps, requestFields } from '@crm/shared/tree';
import { config } from '../../config.ts';
import { need } from '../../core/access.ts';
import { loadFields } from '../../core/base-fields.ts';
import { getChannel } from '../../core/channels.ts';
import { getSender } from '../../core/codes.ts';
import { bad } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { published, type Published } from '../engine/defs.ts';

const LOCK = 715940;
const D = emptyPortal();
export async function loadPortal(db: Db): Promise<PortalSettings> {
  const [s] = await db<{ value: Partial<PortalSettings> }[]>`select value from settings where key = 'portal'`;
  const empty = emptyPortal();
  const v = s?.value;
  return {
    ...empty, ...v, site: { ...empty.site, ...v?.site }, firm: { ...empty.firm, ...v?.firm }, letters: { ...empty.letters, ...v?.letters },
    processes: (v?.processes ?? []).map((p) => ({ ...newPortalProcess(p.id), ...p, fields: p.fields.map((f) => ({ ...f, show: f.show ?? 'same' })) })), profile: (v?.profile ?? []).map((f) => ({ ...f, show: f.show ?? 'same' })),
  };
}
export const portalUrl = (path = ''): string => `${config.publicUrl}/portal${path}`;

/** Способы, которыми сейчас можно прислать код клиенту. */
export async function wayReady(db: Db, way: PortalWay): Promise<boolean> {
  // В Телеграме код приходит от бота, которому клиент уже писал.
  if (way === 'telegram') return !!getChannel('telegram')?.send && (await db`select 1 from contacts c join dialogs d on d.id = c.dialog_id where c.channel = 'telegram' and d.row_id is not null limit 1`).length > 0;
  return !!(await getSender(way)?.ready(db));
}
/** Клиент начинает заявку сам: вручную, по ссылке или с собственной строки. */
export const canStart = (p: Pick<Published, 'def' | 'isBlock'>, baseId: string | null): boolean =>
  !p.isBlock && (p.def.start.kind === 'button' || p.def.start.kind === 'link' || ((p.def.start.kind === 'row' || p.def.start.kind === 'date') && !!baseId && p.def.start.baseId === baseId));
/** Шаг ждёт человека без входа в CRM. */
export const isAsk = (s: Step): boolean => (s.kind === 'task' || s.kind === 'approval') && s.who?.kind === 'external';

const LOCKED = (s: Pick<PortalSettings, 'emailField' | 'phoneField' | 'firmField' | 'firmLead'>) => [s.emailField, s.phoneField, s.firmField, s.firmLead].filter((x): x is string => !!x);
const text = (max: number) => z.string().trim().max(max, 'Слишком длинный текст');
const idList = z.array(z.guid()).max(200);
const known = z.string().min(1).max(60);
export const one = <T extends Record<string, string>>(o: T) => z.enum(Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]);
export const count = (min: number, max: number) => z.number().int().min(min, 'Слишком маленькое число').max(max, 'Слишком большое число');
const process = z.object({
  id: z.guid(), name: text(120).default(''), about: text(500).default(''), start: z.boolean().default(false), by: known.nullable().default(null), cancel: z.boolean().default(false), cancelSteps: z.array(known).max(200).default([]), closedDays: count(0, 3650).nullable().default(null), talk: z.boolean().default(false),
  fields: z.array(z.object({ id: known, name: text(80).default(''), show: one(SHOWS).default('same') })).max(100).default([]), stateWords: one(STATE_WORDS).default('words'), reason: z.boolean().default(false), goods: one(GOODS).default('always'), states: z.array(z.object({ id: known, name: text(80) })).max(200).default([]), answers: z.array(known).max(100).default([]),
});
const body = z.object({
  on: z.boolean(), baseId: z.guid().nullable(), emailField: known.nullable(), phoneField: known.nullable(), ways: z.array(z.enum(WAY_IDS)).max(3), signup: z.enum(['open', 'invite']), firmField: known.nullable(), title: text(80), hello: text(2000),
  signupTeam: z.guid().nullable().default(D.signupTeam), sessionDays: count(1, 365).default(D.sessionDays), firmLead: known.nullable().default(D.firmLead),
  firm: z.object({ act: z.boolean(), documents: z.boolean(), goods: z.boolean(), talk: one(FIRM_TALK) }).default(D.firm), numbers: z.boolean().default(D.numbers), word: z.boolean().default(D.word), files: z.boolean().default(D.files),
  letters: z.object({ reply: one(LETTERS), ask: z.boolean(), minutes: count(0, 1440) }).default(D.letters), openBy: one(STAFF_MAY).default(D.openBy), lookBy: one(STAFF_MAY).default(D.lookBy), lookMinutes: count(5, 480).default(D.lookMinutes),
  staff: one(STAFF_NAMES), staffLabel: text(60), processes: z.array(process).max(100), papers: idList, profile: z.array(z.object({ id: known, name: text(80).default(''), show: one(SHOWS).default('same'), edit: z.boolean() })).max(100), talk: z.boolean(),
  site: z.object({
    chat: z.boolean(), sites: z.array(z.string().max(300)).max(50), forms: idList, title: text(80), hello: text(2000), contact: one(ASK_CONTACT).default(D.site.contact), files: z.boolean().default(D.site.files), days: count(1, 3650).default(D.site.days),
    visitors: count(1, 1000).default(D.site.visitors), messages: count(1, 10_000).default(D.site.messages),
  }),
});

/** Поля, которые клиенту можно показать в карточке. Секрет в карточке клиента это не покупка, а внутренняя запись. */
export const profileFields = (fields: FieldDef[]): FieldDef[] => fields.filter((f) => f.type !== 'secret');
/** Сколько знаков видно у поля, которое точками закрыли только для клиента. */
const SEEN_CHARS = 2;
/** Поле таким, каким его видит клиент: администратор может закрыть открытое и открыть закрытое. */
export const seenAs = (f: FieldDef, show: Show): FieldDef => (show === 'full' ? { ...f, mask: undefined } : show === 'dots' ? { ...f, mask: f.mask ?? SEEN_CHARS } : f);
/** Менять сам клиент может только простые поля: списки сотрудников и чужие строки ему не видны. */
export const canEdit = (f: FieldDef): boolean => !['user', 'team', 'link', 'formula', 'rollup', 'lookup', 'secret'].includes(f.type) && !f.pick && !f.slot && !f.stay && f.mask === undefined;

export async function problemsOf(db: Db, s: PortalSettings): Promise<string[]> {
  const fields = s.baseId ? await loadFields(db, s.baseId) : [];
  return portalProblems(s, (id) => fields.find((f) => f.id === id)?.name, { required: fields.filter((f) => f.required).map((f) => f.id), locked: LOCKED(s) });
}
async function risksOf(db: Db, s: PortalSettings): Promise<{ key: string; text: string }[]> {
  const own = s.baseId ? await loadFields(db, s.baseId) : [];
  const live = new Map<string, FieldDef[]>();
  for (const p of s.processes) live.set(p.id, await published(db, p.id).then((x) => (x ? requestFields(x.def) : [])));
  return portalRisks(s, { process: () => '', field: () => '', masked: (p, id) => isMasked((p ? live.get(p) : own)?.find((f) => f.id === id)) });
}
const unique = <T extends { id: string }>(list: T[]) => list.filter((x, i) => list.findIndex((y) => y.id === x.id) === i);

/** Приводит присланное к тому, что есть в системе. Ссылка на удалённое это ошибка, а не молчание: иначе видимое поле пропало бы незаметно. */
async function check(db: Db, wanted: PortalSettings): Promise<PortalSettings> {
  const s: PortalSettings = { ...wanted, ways: WAY_IDS.filter((w) => wanted.ways.includes(w)), papers: [...new Set(wanted.papers)], processes: unique(wanted.processes), profile: unique(wanted.profile) };
  const fields = s.baseId ? await loadFields(db, s.baseId) : [];
  if (s.baseId && !(await db`select 1 from bases where id = ${s.baseId} and archived_at is null`).length) throw bad('Такой базы нет', { baseId: 'Выберите базу' });
  const pick = (id: string | null, types: string[], key: string, message: string) => {
    if (id && !types.includes(fields.find((f) => f.id === id)?.type ?? '')) throw bad(message, { [key]: 'Выберите поле' });
  };
  pick(s.emailField, ['email'], 'emailField', tr('Клиента узнают по полю типа «Почта»'));
  pick(s.phoneField, ['phone'], 'phoneField', tr('Клиента узнают по полю типа «Телефон»'));
  pick(s.firmField, ['text', 'list', 'link', 'number', 'email', 'phone', 'url'], 'firmField', tr('По такому полю людей одной фирмы не собрать. Выберите связь, список или текст'));
  pick(s.firmLead, ['bool'], 'firmLead', tr('Старшего отмечает поле «Да или нет»'));
  if (s.signupTeam && !(await db`select 1 from teams where id = ${s.signupTeam} and archived_at is null`).length) throw bad('Такой команды нет', { signupTeam: 'Выберите команду' });
  const own = profileFields(fields);
  for (const x of s.profile) {
    const f = own.find((y) => y.id === x.id);
    if (!f) throw bad('В карточке клиента указано поле, которого в базе нет', { profile: 'Уберите это поле' });
    if (x.edit && LOCKED(s).includes(f.id)) throw bad(tr('Поле «{name}» клиент менять не может: по нему система решает, кто он и что ему видно', { name: f.name }), { profile: 'Оставьте только просмотр' });
    if (x.edit && !canEdit(seenAs(f, x.show))) throw bad(tr('Поле «{name}» клиент менять не может: он не видит того, из чего его выбирают', { name: f.name }), { profile: 'Оставьте только просмотр' });
  }
  for (const p of s.processes) {
    const live = await published(db, p.id);
    if (!live) throw bad('Один из процессов кабинета не опубликован. Опубликуйте его или уберите из списка', { processes: 'Процесс не опубликован' });
    checkProcess(s, p, live);
  }
  const papers = await db`select 1 from papers where id = any(${s.papers}::uuid[]) and archived_at is null`;
  if (papers.length < s.papers.length) throw bad('Одного из шаблонов документов больше нет', { papers: 'Уберите его из списка' });
  s.site.sites = [...new Set(wanted.site.sites.filter((x) => x.trim()).map((raw) => {
    const origin = siteOrigin(raw);
    if (!origin) throw bad(tr('«{text}» это не адрес сайта. Пример: https://example.com', { text: raw.slice(0, 100) }), { sites: 'Проверьте адрес' });
    return origin;
  }))];
  s.site.forms = [...new Set(wanted.site.forms)];
  for (const id of s.site.forms) {
    const live = await published(db, id);
    if (live?.def.start.kind !== 'link') throw bad(live ? tr('Процесс «{name}» запускается не по ссылке, поэтому его форму на сайт не поставить', { name: live.name }) : 'Один из процессов для сайта не опубликован', { forms: 'Уберите его из списка' });
  }
  return s;
}
function checkProcess(s: PortalSettings, p: PortalProcess, live: Published): void {
  const fields = requestFields(live.def);
  const steps = allSteps(live.def.steps);
  const fail = (message: string) => bad(tr('Процесс «{name}»: {problem}', { name: live.name, problem: message }), { processes: message });
  p.fields = unique(p.fields).filter((x) => fields.some((f) => f.id === x.id && f.type !== 'secret'));
  p.states = unique(p.states).filter((x) => x.name && (x.id in STATE_IDS || steps.some((y) => y.id === x.id)));
  p.answers = [...new Set(p.answers)].filter((id) => steps.some((y) => y.id === id && isAsk(y)));
  const wasLimited = p.cancelSteps.length > 0;
  p.cancelSteps = [...new Set(p.cancelSteps)].filter((id) => steps.some((y) => y.id === id));
  // Пустой список значит «на любом шаге»: исчезнувший шаг не должен молча разрешить отмену везде.
  if (p.cancel && wasLimited && !p.cancelSteps.length) throw fail(tr('шагов, на которых клиент мог отменить заявку, больше нет. Выберите другие'));
  if (p.start && !canStart(live, s.baseId)) throw fail(tr('клиент не может начать его сам: он запускается событием или со строки другой базы'));
  if (p.by && fields.find((f) => f.id === p.by && f.type === 'link')?.linkBaseId !== s.baseId) throw fail(tr('поле с клиентом должно быть связью с базой клиентов'));
}

export const stepName = (s: Step): string => ('title' in s && typeof s.title === 'string' && s.title.trim() ? s.title.replace(/\{\{[^{}]*\}\}/g, '…') : s.kind === 'end' && s.label ? s.label : tr(KIND_NAME[s.kind]));
const worldProcess = (p: Published, baseId: string | null, form: string | null): PortalWorldProcess => ({
  id: p.id, name: p.name, start: canStart(p, baseId), form,
  fields: requestFields(p.def).filter((f) => f.type !== 'secret').map((f) => ({ id: f.id, name: f.name, type: f.type, ...(f.linkBaseId ? { linkBaseId: f.linkBaseId } : {}), ...(isMasked(f) ? { masked: true } : {}) })),
  steps: allSteps(p.def.steps).map((s) => ({ id: s.id, name: stepName(s), ask: isAsk(s) })),
});

export default async function settings(app: FastifyInstance) {
  const { sql } = app;

  app.get('/settings/portal', async (req): Promise<PortalWorld> => {
    need(req, 'settings');
    const s = await loadPortal(sql);
    const live = await sql<{ id: string; name: string; kind_id: string; version: number; def: ProcessDef; token: string | null }[]>`select p.id, p.name, p.kind_id, v.version, v.def, l.token from processes p join process_versions v on v.process_id = p.id and v.version = p.published
      left join process_links l on l.process_id = p.id and l.active where p.archived_at is null and not p.is_block order by p.name`;
    return {
      settings: s, problems: await problemsOf(sql, s), url: portalUrl(),
      ways: await Promise.all(WAY_IDS.map(async (id) => ({ id, name: tr(PORTAL_WAYS[id]), ready: await wayReady(sql, id) }))),
      papers: await sql<{ id: string; name: string }[]>`select id, name from papers where archived_at is null order by position, name`,
      processes: live.map((p) => worldProcess({ id: p.id, name: p.name, kindId: p.kind_id, isBlock: false, version: p.version, def: p.def }, s.baseId, p.def.start.kind === 'link' ? p.token : null)),
    };
  });

  app.put('/settings/portal', async (req) => {
    const u = need(req, 'settings');
    const b = read(body, req.body);
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${LOCK})`;
      const before = await loadPortal(tx);
      const next = await check(tx, b as PortalSettings);
      const problems = await problemsOf(tx, next);
      // Открыть клиенту больше обычного можно, но тот, кто это включает, подтверждает, что это он.
      const risks = await risksOf(tx, next);
      if (risks.length) {
        const old = await risksOf(tx, before);
        if (risks.some((r) => !old.some((o) => o.key === r.key))) needFresh(req);
      }
      if (next.on && problems.length) throw bad(problems[0], { on: problems[0] });
      if (next.site.chat && !next.site.sites.length) throw bad('Укажите адрес сайта, на котором будет чат: остальным он не откроется', { sites: 'Нужен хотя бы один адрес' });
      await tx`insert into settings (key, value) values ('portal', ${tx.json(next as never)}) on conflict (key) do update set value = excluded.value`;
      // Сменили базу или выключили кабинет: прежние входы больше ничего не открывают.
      if (!next.on || next.baseId !== before.baseId) await tx`delete from portal_sessions where preview_by is null`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Кабинет клиента'), data: { before, after: next } });
      await emit(tx, 'push', { userIds: 'all', topic: 'portal' });
      return { ok: true, problems };
    });
  });
}
