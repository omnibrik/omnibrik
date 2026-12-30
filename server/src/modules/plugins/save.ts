// «Сохранить своё как модуль»: выбранные базы, процессы и разделы вместе со всем, без чего они не работают, одним файлом без данных.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isObj, refsIn, type ConfigDoc, type Obj } from '@crm/shared/config/doc';
import { quoted, tr } from '@crm/shared/i18n';
import { type Level } from '@crm/shared/operations';
import { hostsOf, PLUGIN_FORMAT, type PluginFile, type PluginRight, type PluginSetting } from '@crm/shared/plugin';
import type { ProcessDef, Step } from '@crm/shared/process';
import { can, type Cap } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import type { SessionUser } from '../../core/access.ts';
import { getAction } from '../../core/actions.ts';
import { AppError, bad, forbidden } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { openSecret, sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { exportDoc } from '../config/engine.ts';
import { stepName } from '../engine/steps.ts';
import { ownPart, PARTS, RIGHT_GROUPS } from './parts.ts';
import { secretsIn } from './place.ts';
import { CRM_VERSION, modulesScopes, PERSONAL, PLUGIN_ID, readFile } from './schema.ts';
import { newAuthor, signFile } from './sign.ts';
import { splitId } from './steps.ts';
import { plugin } from './store.ts';

export const saveBody = z.object({
  id: z.string().trim().toLowerCase().max(60).regex(PLUGIN_ID, 'Имя модуля: автор, точка, название латиницей, например example.stock'),
  name: z.string().trim().min(1, 'Напишите название').max(80), about: z.string().trim().min(1, 'Напишите, что модуль делает').max(2000), version: z.string().trim().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/, 'Версия вида 1.0.0').default('1.0.0'), author: z.string().trim().min(1, 'Напишите автора').max(100),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/).default('package'),
  /** Адреса: bases.klienty, processes.sdelka. */
  pick: z.array(z.string().regex(/^[a-zA-Z]+\.[a-z][a-z0-9_]*$/)).min(1, 'Выберите, что войдёт в модуль').max(300),
  sign: z.boolean().default(true),
});

/** Ключ, которым компания подписывает свои модули: по нему другие системы узнают её обновления. Создаётся при первой подписи и наружу не уходит. */
async function authorKey(db: Db): Promise<{ key: string; secret: string }> {
  await db`select pg_advisory_xact_lock(740001)`;
  const [s] = await db<{ value: { key: string; secret: string } }[]>`select value from settings where key = 'moduleAuthor'`;
  if (s) return { key: s.value.key, secret: openSecret(Buffer.from(s.value.secret, 'base64')) };
  const fresh = newAuthor();
  await db`insert into settings (key, value) values ('moduleAuthor', ${db.json({ key: fresh.key, secret: sealSecret(fresh.secret).toString('base64') })})`;
  return fresh;
}

const rank: Level[] = ['none', 'read', 'write', 'remove'];
/** Какие права нужны шагу сверх полного доступа к самим объектам модуля. */
function rightsFor(s: Step, need: (scope: string, level: 'read' | 'write' | 'remove') => void): string | null {
  const byCap = (cap: Cap): boolean => {
    for (const scope of modulesScopes()) for (const [level, caps] of Object.entries(scope.caps ?? {})) if (caps?.includes(cap)) {
      need(scope.id, level as 'read' | 'write' | 'remove');
      return true;
    }
    return ['settings', 'code', 'processes'].includes(cap);
  };
  if (s.kind === 'message' || s.kind === 'mail' || (s.kind === 'paper' && s.consent)) need('inbox', 'write');
  if (s.kind === 'money') byCap(s.op === 'accrual' ? 'payroll_prepare' : 'finance_operate');
  if (s.kind === 'action') {
    const cap = getAction(s.action)?.cap;
    if (cap && !byCap(cap)) return tr('действие «{name}» модулю не доверяют', { name: getAction(s.action)!.name });
  }
  if (s.kind === 'tool') return tr('подключённый сервис в модуль не попадает: в другой системе его нет');
  return null;
}

export async function saveAsModule(app: FastifyInstance, u: SessionUser, b: z.output<typeof saveBody>): Promise<{ file: PluginFile; notes: string[] }> {
  if (!can(u.access, 'settings')) throw forbidden(tr('Сохранить настройку модулем может тот, кому открыты настройки системы'));
  const problems: string[] = [];
  const notes: string[] = [];
  const wrong = b.pick.find((x) => !ownPart(x.split('.')[0]));
  if (wrong) throw bad(tr('«{name}»: в модуль выбирают базы, процессы, разделы, отчёты, калькуляторы и шаблоны документов', { name: wrong }));
  const doc: ConfigDoc = await exportDoc(app.sql, u, { pick: b.pick });
  const all = (await exportDoc(app.sql, u)).parts as Record<string, Record<string, Obj>>;
  for (const x of b.pick) {
    const [part, key] = x.split('.');
    if (!isObj((doc.parts[part] as Obj | undefined)?.[key])) problems.push(tr('«{name}»: такого объекта нет или он вам не открыт', { name: x }));
  }

  const config: Record<string, Record<string, Obj>> = {};
  for (const [part, items] of Object.entries(doc.parts as Record<string, Record<string, Obj>>)) {
    if (!PARTS[part]) {
      const from = [...refsOwners(doc, part)];
      problems.push(tr('Раздел «{part}» в модуль не входит, а на него ссылается {from}', { part, from: from.join(', ') || part }));
      continue;
    }
    if (part === 'roles') {
      // Роль администратора и чужие права с модулем не уезжают: в новой системе их решает её администратор.
      config.roles = Object.fromEntries(Object.entries(items).map(([k, r]) => [k, r.admin === true ? { name: r.name, admin: true } : { name: r.name, color: r.color, about: r.about }]));
      continue;
    }
    config[part] = structuredClone(items);
  }

  // Кому в этой системе открыты выбранные объекты: в новой их откроют тем же ролям.
  for (const [role, r] of Object.entries(all.rights ?? {})) {
    if (all.roles?.[role]?.admin) continue;
    const own: Obj = {};
    for (const group of RIGHT_GROUPS) {
      const list = isObj(r[group]) ? (r[group] as Obj) : {};
      const found: Obj = {};
      for (const key of Object.keys(config[group] ?? {})) {
        const kind = group === 'processes' ? String(config.processes[key].kind ?? '').replace(/^kinds\./, '') : '';
        const value = list[key] ?? (kind && isObj(r.kinds) ? (r.kinds as Obj)[kind] : undefined);
        if (value !== undefined && value !== null && value !== 'none') found[key] = value;
      }
      if (Object.keys(found).length) own[group] = found;
    }
    if (!Object.keys(own).length) continue;
    const mine = all.roles?.[role];
    (config.roles ??= {})[role] ??= { name: mine?.name ?? role, color: mine?.color, about: mine?.about };
    (config.rights ??= {})[role] = own;
  }

  // Секреты: в файле их имена, а значения впишет администратор новой системы.
  const settings: PluginSetting[] = [];
  const ids = new Map<string, string>();
  secretsIn(config, (name) => {
    if (!ids.has(name)) {
      const id = `key${ids.size + 1}`;
      ids.set(name, id);
      settings.push({ id, name, kind: 'secret', required: true });
    }
    return ids.get(name)!;
  });

  const rights = new Map<string, PluginRight['level']>();
  const need = (scope: string, level: PluginRight['level']) => {
    if (rank.indexOf(level) > rank.indexOf(rights.get(scope) ?? 'none')) rights.set(scope, level);
  };
  const hosts = new Set<string>();
  const needs = new Set<string>();
  for (const p of Object.values(config.processes ?? {})) for (const s of allSteps(((p.def ?? p.draft) as ProcessDef | undefined)?.steps ?? [])) {
    const where = tr('Процесс «{name}», шаг «{step}»', { name: String(p.name), step: stepName(s) });
    const no = rightsFor(s, need);
    if (no) problems.push(`${where}: ${no}`);
    if (s.kind === 'http') {
      const host = /^https?:\/\/([^/?#{}]+)(?=[/?#]|$)/i.exec(s.url.trim())?.[1];
      if (host) hosts.add(host.toLowerCase());
      else problems.push(tr('{where}: имя сервера в запросе должно быть написано полностью, без подстановок', { where }));
    }
    if (s.kind === 'action' && s.action.includes(':')) needs.add(splitId(s.action)[0]);
  }
  for (const s of Object.values(config.sections ?? {})) for (const x of Array.isArray(s.blocks) ? (s.blocks as Obj[]) : []) if (x.kind === 'module') needs.add(String(x.module));
  if (Object.values(config.bases ?? {}).some((x) => isObj(x.fields) && Object.values(x.fields).some((f) => isObj(f) && f.personal === true))) rights.set(PERSONAL, 'read');
  if (needs.size) notes.push(tr('Модулю понадобятся другие модули: {list}', { list: [...needs].map((x) => plugin(x)?.name ?? x).join(', ') }));
  if (problems.length) throw new AppError(422, 'problems', problems.join('\n'));

  const why = tr('Нужно процессам модуля');
  const file: PluginFile = {
    format: PLUGIN_FORMAT, id: b.id, name: b.name, about: b.about, version: b.version, author: { name: b.author }, crm: CRM_VERSION, icon: b.icon,
    rights: [...rights].map(([scope, level]) => ({ scope, level, of: 'all', why: scope === PERSONAL ? tr('В базах модуля есть поля с отметкой «Личное»') : why })), hosts: [...hosts].map((host) => ({ host, why: tr('Запросы из процессов модуля') })), needs: [...needs], settings,
    config: Object.fromEntries(Object.entries(config).filter(([, x]) => Object.keys(x).length)), steps: [], events: [], schedule: [], buttons: [], hooks: [], channels: [], panels: [], code: '', pages: {},
  };
  // Тем же разбором, которым файл встретит новая система.
  readFile(JSON.stringify(file));
  hostsOf(file);
  return app.sql.begin(async (tx) => {
    await audit(tx, { userId: u.id, action: 'export', entity: 'plugin', entityId: b.id, title: b.name, data: { version: b.version } });
    return { file: b.sign ? signFile(JSON.parse(JSON.stringify(file)) as PluginFile, await authorKey(tx)) : file, notes };
  });
}
const refsOwners = (doc: ConfigDoc, part: string): Set<string> => {
  const out = new Set<string>();
  for (const [p, items] of Object.entries(doc.parts)) if (PARTS[p] && isObj(items)) for (const [, x] of Object.entries(items)) if ([...refsIn(x)].some((r) => r.startsWith(`${part}.`))) out.add(`${tr(PARTS[p].one)} ${quoted(String((x as Obj).name ?? ''))}`);
  return out;
};
