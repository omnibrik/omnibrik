// Жизнь модуля: поставить, обновить, вернуть прошлую версию, выключить, удалить. Всё идёт одной транзакцией: или целиком, или никак.
import type { FastifyInstance } from 'fastify';
import type { Obj } from '@crm/shared/config/doc';
import type { Json } from '@crm/shared/fields';
import { lang, phrase, tr, type Lang } from '@crm/shared/i18n';
import { compareVersions, EVERY_HANDLER, rulesOf, say, widerHosts, widerRights, type PluginFile, type Preview, type RemovePlan } from '@crm/shared/plugin';
import type { ProcessDef, Step } from '@crm/shared/process';
import { authorIssues } from '@crm/shared/publish';
import { can, CAPS, FULL_BASE, FULL_PROCESS, isAdmin, type Access, type RoleAccess } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import { loadAccess, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad, conflict, forbidden } from '../../core/errors.ts';
import { audit, emit, notify, on } from '../../core/events.ts';
import { runInside } from '../../core/inside.ts';
import { companyLang, inLang } from '../../core/lang.ts';
import { refreshMoney } from '../../core/rates.ts';
import { newToken, sealSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { Limits } from '../access/limits.ts';
import { createUser, setStatus } from '../access/staff.ts';
import { newSecret } from '../api/hooks.ts';
import { applyConfig, openNames, planConfig, readDocs } from '../config/engine.ts';
import { runModule } from '../engine/code/sandbox.ts';
import { stepName } from '../engine/steps.ts';
import { loadWorkdays, nextRun } from '../engine/time.ts';
import { loadWorld } from '../processes/world.ts';
import { LINKS, PARTS } from './parts.ts';
import { place, remembered, secretName, secretsIn, type Known, type Placed } from './place.ts';
import { approvedOf, hostViews, reachOf, rightText, rightViews, syncRights } from './rights.ts';
import { loadRules, STANDARD } from './rules.ts';
import { adminIds, boxLimits, scheduleOf, switches } from './runner.ts';
import { ICON_NAMES, needHost, PERSONAL, readFile } from './schema.ts';
import { authorOf, digest } from './sign.ts';
import { actionId, registerAll, splitId } from './steps.ts';
import { announce, plugins, readPlugins, refreshPlugins, secretOf, type Live } from './store.ts';
import { speak, usual } from './words.ts';

export interface InstallInput {
  /** Файл, как его прислали. */
  raw: unknown;
  /** Откуда: адрес или пусто. */
  source?: string;
  /** Администратор согласен с правами и адресами. */
  consent?: boolean;
  /** Отпечаток показанного. */
  stamp?: string;
  /** Где человек согласился взять версию модуля вместо своей правки. */
  take?: string[];
  /** Разработка: та же или более старая версия ставится поверх. Так же возвращают прошлую версию. */
  again?: boolean;
}
export interface Installed {
  preview: Preview;
  /** Обновление ждёт согласия на новые права. */
  waiting: boolean;
}

/** Ставит модули администратор и тот, чьей роли это доверили. */
export const needKeeper = (u: SessionUser): void => {
  if (!can(u.access, 'modules')) throw forbidden(tr('Модули ставит администратор или тот, чьей роли он это доверил: право «{name}»', { name: CAPS.modules }));
};
/** Кому доверили модули, тот не даст модулю больше, чем может сам: иначе через модуль он получил бы чужие права. */
export async function needWithin(tx: Db, u: SessionUser, p: Pick<Live, 'roleId' | 'name'>): Promise<void> {
  if (isAdmin(u.access) || !p.roleId) return;
  if (!(await Limits.load(tx, u)).fits(p.roleId)) throw forbidden(tr('Модулю «{name}» нужно больше прав, чем есть у вас. Такой модуль ставит и включает администратор', { name: p.name }));
}

class Undo extends Error {
  result: Installed;
  constructor(result: Installed) {
    super('undo');
    this.result = result;
  }
}
/** Общая транзакция: маршруты и настройка внутри неё работают как обычно. */
async function together<T>(app: FastifyInstance, user: SessionUser, fn: (tx: Db) => Promise<T>): Promise<T> {
  return (await app.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(740000)`;
    return runInside({ tx, userId: user.id, user }, () => fn(tx));
  })) as T;
}

/** Свои базы, которых ещё нет: код часто берёт их id в первых же строках. */
const blankOwn = (f: PluginFile): Pick<Live['own'], 'bases' | 'processes'> => {
  const config = f.config as Record<string, Record<string, { fields?: object }>>;
  return {
    bases: Object.fromEntries(Object.entries(config.bases ?? {}).map(([k, b]) => [k, { id: '', fields: Object.fromEntries(Object.keys(b.fields ?? {}).map((x) => [x, ''])) }])),
    processes: Object.fromEntries(Object.keys(config.processes ?? {}).map((k) => [k, { id: '' }])),
  };
};
/** Есть ли в коде все названные функции. Код при этом загружается в песочнице, но ничего не вызывает. */
export async function checkCode(f: PluginFile): Promise<void> {
  if (!f.code.trim()) return;
  const r = await runModule(`check:${f.id}`, { code: f.code, fn: null, input: 'null', about: JSON.stringify({ marks: {}, settings: {}, lang: lang(), companyLang: companyLang(), ...blankOwn(f) }), limits: boxLimits({ limits: STANDARD }) }, async () => JSON.stringify({ error: { message: tr('При загрузке модуля обращаться к системе нельзя: делайте это внутри функций'), code: 'bad' } }));
  if (r.error) throw bad(tr('Код модуля не загружается: {text}', { text: r.error.line ? tr('{text} (строка {line})', { text: r.error.text, line: String(r.error.line) }) : r.error.text }));
  const known = r.value as string[];
  const wanted = [...EVERY_HANDLER(f).flatMap((h) => ('fn' in h ? [h.fn] : [])), ...f.panels.flatMap((p) => ['blocks' in p.view ? p.view.blocks : [], p.actions].flat())];
  const lost = [...new Set(wanted)].filter((x) => !known.includes(x));
  if (lost.length) throw bad(tr('В коде модуля нет функций: {list}. Их нужно объявить так: export async function {name}(input) { … }', { list: lost.join(', '), name: lost[0] }));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Прежние значения, которые подходят новой версии, и обычные значения для остального. */
function startSettings(f: PluginFile, old: Live | null): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const s of f.settings) {
    if (s.kind === 'secret') continue;
    const before = old?.file.settings.find((x) => x.id === s.id);
    const value = before?.kind === s.kind ? old!.settings[s.id] : undefined;
    if (value !== undefined && (s.kind !== 'choice' || s.options?.some((x) => x.id === value))) out[s.id] = value;
    else if (s.default !== undefined) out[s.id] = usual(s)!;
  }
  if (old?.settings['@mcp'] && f.mcp && f.mcp.url === old.file.mcp?.url) out['@mcp'] = old.settings['@mcp'];
  return out;
}

/** Кому компания доверяет писать модули. Собственный ключ компании доверен всегда. */
async function needAuthor(db: Db, key: string | null): Promise<void> {
  const authors = await choiceOf(db, 'moduleAuthors');
  if (authors === 'any') return;
  if (!key) throw forbidden(tr('У файла нет подписи автора, а в правилах модулей разрешены только подписанные'));
  if (authors === 'signed' || (await loadRules(db)).known.some((a) => a.key === key)) return;
  const [own] = await db`select 1 from settings where key = 'moduleAuthor' and value ->> 'key' = ${key}`;
  if (!own) throw forbidden(tr('Этого автора нет в списке тех, кому вы доверяете. Список лежит в «Правилах» на странице «Модули». Ключ автора: {key}', { key }));
}

export async function install(app: FastifyInstance, user: SessionUser, input: InstallInput, dry: boolean): Promise<Installed> {
  needKeeper(user);
  // Сначала проверка: чужой файл вместо модуля это обычная ошибка человека, и ответ называет её словами.
  const file = readFile(input.raw);
  const raw = (typeof input.raw === 'string' ? JSON.parse(input.raw) : input.raw) as object;
  const key = authorOf(raw);
  await needAuthor(app.sql, key);
  await checkCode(file);
  try {
    const done = await together(app, user, async (tx) => {
      // Файл, скачанный по адресу, приходит текстом, а хранится как объект: по нему видно версию и по нему возвращают прошлую.
      const r = await put(app, tx, user, { ...input, raw, file, key }, dry);
      if (dry || r.preview.problems.length) throw new Undo(r);
      return r;
    });
    return done;
  } catch (e) {
    if (!(e instanceof Undo)) throw e;
    if (!dry && e.result.preview.problems.length) throw new AppError(422, 'problems', e.result.preview.problems[0]);
    return e.result;
  } finally {
    // И после показа тоже: пока он шёл, шаги нового модуля были объявлены, чтобы проверить его процессы. Валюты настройка тоже перечитывала.
    await refreshPlugins(app.sql);
    await refreshMoney(app.sql);
  }
}

async function put(app: FastifyInstance, tx: Db, user: SessionUser, input: InstallInput & { file: PluginFile; key: string | null }, dry: boolean): Promise<Installed> {
  const { file, key } = input;
  const [was = null] = await readPlugins(tx, file.id);
  const old = was && was.state !== 'removed' ? was : null;
  const [saved] = was ? await tx<{ author_key: string | null }[]>`select author_key from plugins where id = ${was.id} for update` : [];
  // Имя модуля принадлежит автору: иначе под видом обновления пришёл бы чужой код с уже одобренными правами.
  if (old && saved?.author_key && saved.author_key !== key) {
    throw bad(key ? tr('Модуль «{id}» подписан другим автором. Это не обновление вашего модуля, а чужой файл с таким же именем', { id: file.id }) : tr('Стоящий модуль подписан автором, а в этом файле подписи нет. Возьмите подписанный файл'));
  }
  if (old && !input.again) {
    const diff = compareVersions(file.version, old.version);
    if (diff === 0) throw conflict(same(digest(file), digest(old.file)) ? tr('Эта версия уже стоит') : tr('Версия {v} уже стоит, но содержимое другое. Попросите автора поднять номер версии', { v: file.version }));
    if (diff < 0) throw conflict(tr('Стоит версия новее: {v}. Вернуть прошлую можно на странице модуля', { v: old.version }));
  }
  const missingNeeds: string[] = [];
  for (const id of file.needs) if (!(await tx`select 1 from plugins where code = ${id} and state = 'on'`).length) missingNeeds.push(id);

  const asked = approvedOf(file);
  const wider = !old || widerRights(old.approved.rights, asked.rights).length > 0 || widerHosts(old.approved.hosts, asked.hosts).length > 0;
  const stranger = !!old && !saved?.author_key && !!key;

  const preview: Preview = {
    id: file.id, name: say(file.name), about: say(file.about), icon: file.icon, version: file.version, author: file.author.name, authorUrl: file.author.url ?? null, from: old?.version ?? null, sign: key ? 'ok' : 'none', key, sameAuthor: !old || saved?.author_key === key,
    rights: rightViews(file.rights, old?.approved.rights ?? null), hosts: hostViews(file, old?.approved.hosts ?? null), dropped: old ? widerRights(asked.rights, old.approved.rights).map(rightText) : [], consent: wider, changes: [], kept: [],
    adds: {
      steps: file.steps.map((s) => say(s.name)), buttons: file.buttons.map((b) => say(b.name)), panels: file.panels.map((p) => say(p.name)), channels: file.channels.map((c) => say(c.name)), events: [...new Set(file.events.map((e) => e.on))], hooks: file.hooks.length, schedule: file.schedule.length,
    },
    warnings: [], problems: missingNeeds.map((id) => tr('Нужен модуль «{id}»: его шаги стоят в процессах этого. Сначала поставьте его', { id })), stamp: '',
  };
  if (rulesOf(await loadRules(tx), file.id).personal === 'none' && file.rights.some((r) => r.scope === PERSONAL)) preview.warnings.push(tr('Личных полей он не увидит, хотя и просит: так решено в правилах модулей'));
  const strange = [...new Set([file.icon, ...file.buttons.map((b) => b.icon), ...file.channels.map((c) => c.icon)])].filter((x) => !ICON_NAMES.includes(x));
  if (strange.length) preview.warnings.push(tr('Таких значков в CRM нет, на их месте будет знак вопроса: {list}', { list: strange.join(', ') }));
  if (stranger) preview.warnings.push(tr('Прежняя версия была без подписи, а эта подписана. Убедитесь, что автор тот же'));

  // Согласия нет: обновление запоминается и ждёт, а работает прежняя версия с прежними правами.
  if (!dry && wider && !input.consent) {
    if (!old) throw new AppError(409, 'consent', tr('Модуль ставят после согласия с его правами. Посмотрите их и подтвердите'));
    await tx`update plugins set pending = ${JSON.stringify(input.raw)}::text::json where id = ${old.id}`;
    await audit(tx, { userId: user.id, action: 'offer', entity: 'plugin', entityId: old.id, title: preview.name, data: { version: file.version } });
    await notify(tx, await adminIds(tx), phrase('Новая версия модуля «{name}» просит больше прав. Пока вы не согласитесь, работает прежняя', { name: preview.name }), `/settings/modules/${file.id}`);
    await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
    await announce(tx);
    return { preview, waiting: true };
  }

  const settings = startSettings(file, was);
  // Роль и сотрудника модуля видят все, поэтому называются они на языке компании, а не того, кто ставит.
  const id = await inLang(null, () => savePlugin(tx, user, { file, key, was, old, settings, source: input.source ?? '' }));
  const name = clip(say(file.name), 60);
  const [fresh] = await readPlugins(tx, file.id);
  // Процессы модуля публикуются с его же шагами, поэтому шаги объявлены раньше них.
  registerAll(app, [...plugins().filter((p) => p.code !== file.id), fresh]);
  const known = await tx<Known[]>`select part, local, object_id as id, own, base, lang from plugin_objects where plugin_id = ${id}`;
  // То, что уже стоит, остаётся на своём языке: компания могла его сменить, а её таблицы от этого не переименовываются. Новое приходит на нынешнем.
  const langs = new Map(known.map((k) => [`${k.part}.${k.local}`, k.lang]));
  const langOf = (address: string): Lang => langs.get(address) ?? companyLang();
  const spoken = (f: PluginFile): PluginFile => ({ ...f, config: speak(f.config, langOf) });
  const names = await openNames(tx);
  const docs = await readDocs(tx, names);
  const mayAll = (part: string) => asked.rights.some((r) => r.scope === part && r.of === 'all');
  const plan = place(names, docs, { code: file.id, file: spoken(file), old: old && spoken(old.file), known: [...known], take: input.take ?? [], mayAll });
  preview.kept = plan.kept;
  preview.warnings.push(...plan.notes);
  preview.problems.push(...plan.problems);
  const label = tr('Модуль «{name}» {version}', { name, version: file.version });

  if (!preview.problems.length) await setUp(app, tx, user, { file, id, plan, preview, label, known: [...known], docs, langOf });

  const [next] = await readPlugins(tx, file.id);
  await syncRights(tx, next);
  if (!isAdmin(user.access) && !preview.problems.length) {
    try {
      await needWithin(tx, user, next);
    } catch (e) {
      preview.problems.push((e as Error).message);
    }
  }
  if (!preview.problems.length) preview.problems.push(...(await processProblems(tx, next)));
  await syncWork(tx, next);
  await syncSecrets(tx, next);
  preview.stamp = digest([digest(file), old?.version ?? null, preview.changes, preview.kept.map((k) => k.path), preview.rights, preview.hosts]);
  if (!dry && input.stamp && input.stamp !== preview.stamp) throw conflict(tr('Пока вы смотрели, система изменилась. Посмотрите ещё раз, что появится'));
  if (!dry) {
    await tx`insert into plugin_versions (plugin_id, version, file, source, by_id) values (${id}, ${file.version}, ${JSON.stringify(input.raw)}::text::json, ${input.source ?? ''}, ${user.id})`;
    await audit(tx, { userId: user.id, action: old ? 'update' : 'install', entity: 'plugin', entityId: id, title: name, data: { version: file.version, from: old?.version ?? null, rights: file.rights.map((r) => `${r.scope}:${r.level}:${r.of}`), hosts: asked.hosts } });
    await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
    await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
    await announce(tx);
  }
  return { preview, waiting: false };
}

async function savePlugin(tx: Db, user: SessionUser, o: { file: PluginFile; key: string | null; was: Live | null; old: Live | null; settings: Record<string, Json>; source: string }): Promise<string> {
  const { file, was, old } = o;
  const name = clip(say(file.name), 60);
  const common = {
    name, version: file.version, file: tx`${JSON.stringify(file)}::text::json`, rights: tx.json(approvedOf(file) as never), settings: tx.json(o.settings as never), author_key: o.key, stopped: null, pending: null, fails: 0, failing_since: null, updated_at: new Date(),
  };
  if (old) {
    await tx`update plugins set name = ${name}, version = ${file.version}, file = ${JSON.stringify(file)}::text::json, rights = ${common.rights}, settings = ${common.settings}, author_key = ${o.key}, pending = null, fails = 0, failing_since = null, updated_at = now(), source = case when ${o.source} = '' then source else ${o.source} end where id = ${old.id}`;
    // Сменился язык компании, а не название модуля: роль и сотрудник остаются такими, какими их знают.
    if (name !== clip(say(old.file.name), 60)) {
      await tx`update roles set name = ${await roleName(tx, name, old.roleId)} where id = ${old.roleId}`;
      await tx`update users set name = ${tr('Модуль «{name}»', { name })} where id = ${old.userId}`;
    }
    return old.id;
  }
  // Сотрудник-агент со своей ролью: модуль работает от его имени, поэтому его видно в журнале и в истории строк.
  const [role] = await tx<{ id: string }[]>`insert into roles (name, color, about, position) values (${await roleName(tx, name, null)}, 'slate', ${tr('Права модуля. Их меняет установка и настройка модуля, выдавать эту роль людям не нужно')}, 1000) returning id`;
  const agent = await createUser(tx, user, { name: tr('Модуль «{name}»', { name }), login: await freeLogin(tx, file.id), roleIds: [role.id] });
  await tx`update users set kind = 'agent', password_hash = '!', must_change_password = false where id = ${agent.id}`;
  const fresh = { user_id: agent.id, role_id: role.id, hook_token: newToken(), sign_secret: sealSecret(newSecret()), installed_by: user.id, source: o.source };
  if (was) {
    await tx`update plugins set name = ${name}, version = ${file.version}, file = ${JSON.stringify(file)}::text::json, rights = ${common.rights}, settings = ${common.settings}, author_key = ${o.key}, state = 'on', stopped = null, pending = null, fails = 0, failing_since = null,
      user_id = ${fresh.user_id}, role_id = ${fresh.role_id}, hook_token = ${fresh.hook_token}, sign_secret = ${fresh.sign_secret}, installed_by = ${user.id}, installed_at = now(), updated_at = now(), source = ${o.source} where id = ${was.id}`;
    return was.id;
  }
  const [p] = await tx<{ id: string }[]>`insert into plugins (code, name, version, file, rights, settings, author_key, source, user_id, role_id, hook_token, sign_secret, installed_by)
    values (${file.id}, ${name}, ${file.version}, ${JSON.stringify(file)}::text::json, ${common.rights}, ${common.settings}, ${o.key}, ${o.source}, ${fresh.user_id}, ${fresh.role_id}, ${fresh.hook_token}, ${fresh.sign_secret}, ${user.id}) returning id`;
  return p.id;
}
async function roleName(tx: Db, name: string, own: string | null): Promise<string> {
  for (let n = 1; ; n++) {
    const text = tr('Модуль «{name}»', { name: n === 1 ? name : `${name} ${n}` });
    if (!(await tx`select 1 from roles where lower(name) = lower(${text}) and id is distinct from ${own}`).length) return text;
  }
}
async function freeLogin(tx: Db, code: string): Promise<string> {
  const wanted = `module.${code}`.replace(/[^a-z0-9._-]/g, '').slice(0, 36);
  for (let n = 1; ; n++) {
    const login = n === 1 ? wanted : `${wanted.slice(0, 34)}${n}`;
    if (!(await tx`select 1 from users where login = ${login}`).length) return login;
  }
}

/** Применяет часть единой настройки и запоминает, что получилось. */
async function setUp(app: FastifyInstance, tx: Db, user: SessionUser, o: { file: PluginFile; id: string; plan: Placed; preview: Preview; label: string; known: Known[]; docs: Record<string, any>; langOf: (address: string) => Lang }): Promise<void> {
  const { plan, preview } = o;
  const doc = { version: 1, parts: plan.parts, remove: plan.remove };
  if (Object.keys(plan.parts).length || plan.remove.length) {
    const options = { publish: plan.publish };
    const { plan: seen } = await planConfig(app, user, doc, options);
    preview.changes = seen.changes.map((c) => ({ title: c.title, kind: c.kind, lines: c.lines, path: c.path }));
    preview.warnings.push(...seen.warnings.map((w) => w.text));
    preview.problems.push(...seen.problems.map((p) => p.text));
    if (preview.problems.length) return;
    if (seen.changes.length) await applyConfig(app, user, doc, { ...options, stamp: seen.stamp, source: 'file', label: o.label });
  }
  // Что стало на самом деле: по этому следующее обновление узнает правки людей.
  const names = await openNames(tx);
  const now = await readDocs(tx, names, (part) => part in PARTS);
  for (const [address, path] of plan.map) {
    const [part, local] = address.split('.');
    const key = path.slice(part.length + 1);
    const object = names.byKey(part, key);
    if (!object) continue;
    const own = PARTS[part].how === 'own';
    // Убранное человеком: прошлая запись остаётся, чтобы и следующее обновление его не вернуло.
    if (object.archived && o.known.some((k) => k.part === part && k.local === local)) continue;
    const base = own ? remembered(now[part]?.[key] as Obj | undefined, plan.wanted.get(path)) : null;
    await tx`insert into plugin_objects (plugin_id, part, local, object_id, own, base, lang) values (${o.id}, ${part}, ${local}, ${object.id}, ${own}, ${base && JSON.stringify(base)}::text::json, ${o.langOf(address)})
      on conflict (plugin_id, part, local) do update set object_id = excluded.object_id, own = excluded.own, base = excluded.base, lang = excluded.lang`;
  }
  for (const address of plan.left) {
    const [part, local] = address.split('.');
    await tx`delete from plugin_objects where plugin_id = ${o.id} and part = ${part} and local = ${local}`;
  }
}

// ——— Процессы модуля не шире его прав ———

/** Как видел бы систему автор, у которого есть ровно то, что одобрили модулю, и полный доступ к его собственным объектам. */
async function moduleAccess(tx: Db, p: Live): Promise<Access> {
  const access = await loadAccess(tx, p.userId!, null);
  const own = (part: string) => p.objects.filter((o) => o.own && o.part === part).map((o) => o.id);
  const extra: RoleAccess = {
    // Адреса запросов и код проверяются отдельно, ниже: в процессе они те же, что показали администратору.
    roleId: 'own', admin: false, caps: ['settings', 'code', 'processes'], bases: Object.fromEntries(own('bases').map((id) => [id, FULL_BASE])), kinds: {}, processes: Object.fromEntries(own('processes').map((id) => [id, FULL_PROCESS])), sections: {},
    reports: Object.fromEntries(own('reports').map((id) => [id, { view: true }])), calculators: Object.fromEntries(own('calculators').map((id) => [id, { view: true }])),
  };
  return { ...access, roles: [...access.roles, extra] };
}
async function processProblems(tx: Db, p: Live): Promise<string[]> {
  const ids = p.objects.filter((o) => o.own && o.part === 'processes').map((o) => o.id);
  if (!ids.length) return [];
  const list = await tx<{ id: string; name: string; draft: ProcessDef }[]>`select id, name, draft from processes where id = any(${ids}::uuid[]) and archived_at is null`;
  const access = await moduleAccess(tx, p);
  const out: string[] = [];
  for (const x of list) {
    const world = await loadWorld(tx, access, x.id);
    const title = (id: string) => {
      const s = allSteps(x.draft.steps).find((y) => y.id === id);
      return s ? tr('Процесс «{name}», шаг «{step}»', { name: x.name, step: stepName(s) }) : tr('Процесс «{name}»', { name: x.name });
    };
    for (const i of authorIssues(x.draft, world)) if (!i.warn) out.push(tr('{where}: модулю это не одобрено. {text}', { where: title(i.stepId), text: i.text }));
    for (const s of allSteps(x.draft.steps)) for (const text of stepProblems(p, s)) out.push(tr('{where}: {text}', { where: title(s.id), text }));
  }
  return out;
}
/** То, чего общая проверка автора не знает: адреса, секреты и сообщения клиентам. */
function stepProblems(p: Live, s: Step): string[] {
  const out: string[] = [];
  const talks = p.approved.rights.some((r) => r.scope === 'inbox' && r.level !== 'read');
  const secrets = p.file.settings.filter((x) => x.kind === 'secret').map((x) => secretName(p.code, x.id));
  if (s.kind === 'http') {
    const fixed = /^https?:\/\/[^/?#{}]+(?=[/?#]|$)/i.exec(s.url.trim())?.[0];
    if (!fixed) out.push(tr('имя сервера в запросе должно быть написано полностью, без подстановок'));
    else {
      try {
        needHost(p.approved.hosts, fixed);
      } catch (e) {
        out.push((e as Error).message);
      }
    }
  }
  for (const name of secretsIn([s])) if (!secrets.includes(name)) out.push(tr('секрет «{name}» модулю не принадлежит', { name }));
  if ((s.kind === 'message' || s.kind === 'mail' || (s.kind === 'paper' && s.consent)) && !talks) out.push(tr('чтобы писать клиентам, модулю нужно право inbox с ступенью write'));
  if (s.kind === 'tool' && s.connectionId) out.push(tr('чужой подключённый сервис в процессе модуля стоять не может. Свой укажите в mcp, а шаг опишите в steps'));
  if (s.kind === 'action' && s.action.includes(':')) {
    const [code] = splitId(s.action);
    if (code !== p.code && !p.file.needs.includes(code)) out.push(tr('шаг чужого модуля «{name}», которого нет в needs', { name: code }));
  }
  return out;
}

// ——— То, что следует из файла и настроек ———

/** Подписки на события и расписания: у выключенного модуля их нет. */
export async function syncWork(tx: Db, p: Live): Promise<void> {
  await tx`delete from plugin_waits where plugin_id = ${p.id}`;
  if (p.state !== 'on') return;
  for (const e of p.file.events) {
    // О том, чего модулю не открыли, он не узнает даже из события.
    const [bases, processes] = [reachOf(p, 'bases', e.bases), reachOf(p, 'processes', e.processes)];
    if (e.on.startsWith('row.') ? bases?.length === 0 : e.on.startsWith('request.') || e.on.startsWith('task.') ? processes?.length === 0 : e.on.startsWith('message.') ? !p.approved.rights.some((r) => r.scope === 'inbox') : !p.approved.rights.some((r) => r.scope === 'people')) continue;
    await tx`insert into plugin_waits (plugin_id, event, handler, base_ids, process_ids, user_id) values (${p.id}, ${e.on}, ${tx.json(e.run as never)}, ${e.on.startsWith('row.') ? bases : null}, ${/^(request|task)\./.test(e.on) ? processes : null}, ${p.userId})`;
  }
  const work = await loadWorkdays(tx);
  await tx`delete from plugin_schedule where plugin_id = ${p.id} and name <> all(${p.file.schedule.map((s) => s.id)})`;
  for (const s of p.file.schedule) await tx`insert into plugin_schedule (plugin_id, name, next_at) values (${p.id}, ${s.id}, ${nextRun(scheduleOf(s), new Date(), work)}) on conflict (plugin_id, name) do update set next_at = least(plugin_schedule.next_at, excluded.next_at)`;
}
/** Часы компании перевели в другой пояс: «в девять утра» наступает уже в другую минуту. То, чему уже пора, сработает как было. */
on('module_hours', async (tx) => {
  const work = await loadWorkdays(tx);
  for (const p of plugins().filter((x) => x.state === 'on')) for (const s of p.file.schedule) await tx`update plugin_schedule set next_at = ${nextRun(scheduleOf(s), new Date(), work)} where plugin_id = ${p.id} and name = ${s.id} and next_at > now()`;
});
/** Секреты, которыми пользуются процессы модуля, лежат ещё и среди секретов системы под его именем. */
export async function syncSecrets(tx: Db, p: Live): Promise<void> {
  const used = new Set(secretsIn(p.file.config));
  for (const s of p.file.settings) {
    if (s.kind !== 'secret') continue;
    const name = secretName(p.code, s.id);
    const value = used.has(s.id) ? await secretOf(tx, p, s.id) : null;
    if (value === null) await tx`delete from secrets where name = ${name}`;
    else await tx`insert into secrets (name, value, created_by) values (${name}, ${sealSecret(value)}, ${p.installedBy}) on conflict (name) do update set value = excluded.value`;
  }
}

// ——— Выключить и включить ———

switches.off = async (tx, p) => {
  await tx`delete from plugin_waits where plugin_id = ${p.id}`;
  await tx`delete from plugin_schedule where plugin_id = ${p.id}`;
  // Ключи внешней программы перестают работать вместе с сотрудником-агентом.
  await tx`update users set status = 'blocked', updated_at = now() where id = ${p.userId} and status = 'active'`;
  await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
  await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
};
export async function turn(app: FastifyInstance, user: SessionUser, code: string, on: boolean): Promise<void> {
  needKeeper(user);
  await together(app, user, async (tx) => {
    const [p] = await readPlugins(tx, code);
    if (!p || p.state === 'removed') throw bad('Такого модуля нет');
    if ((p.state === 'on') === on) return;
    if (on) await needWithin(tx, user, p);
    await tx`update plugins set state = ${on ? 'on' : 'off'}, stopped = null, fails = 0, failing_since = null where id = ${p.id}`;
    if (on) {
      await tx`update users set status = 'active', updated_at = now() where id = ${p.userId}`;
      const next: Live = { ...p, state: 'on' };
      await syncRights(tx, next);
      await syncWork(tx, next);
      await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
      await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
    } else await switches.off(tx, p, '');
    await audit(tx, { userId: user.id, action: on ? 'enable' : 'disable', entity: 'plugin', entityId: p.id, title: p.name });
    await announce(tx);
  });
  await refreshPlugins(app.sql);
}

// ——— Удалить ———

/** Чьи процессы пользуются этими шагами: и в черновике, и в опубликованной версии. */
export const usedIn = async (db: Db, ids: string[], except: string[] = []): Promise<string[]> =>
  (ids.length ? await db<{ name: string }[]>`select p.name from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and p.id <> all(${except}::uuid[])
    and exists (select 1 from unnest(${ids}::text[]) x where strpos(p.draft::text, to_json(x)::text) > 0 or strpos(v.def::text, to_json(x)::text) > 0) order by p.name` : []).map((x) => x.name);
export async function removePlan(sql: Sql, p: Live): Promise<RemovePlan> {
  const names = await sql.begin(async (tx) => {
    const n = await openNames(tx);
    return p.objects.filter((o) => o.own).flatMap((o) => {
      const key = n.key(o.part, o.id);
      const x = key ? n.byKey(o.part, key) : null;
      return x && !x.archived ? [{ ...o, name: x.name, path: `${o.part}.${x.key}` }] : [];
    });
  }) as { part: string; id: string; name: string; path: string }[];
  const rows = new Map((await sql<{ id: string; n: number }[]>`select base_id as id, count(*) as n from rows where deleted_at is null and base_id = any(${names.filter((x) => x.part === 'bases').map((x) => x.id)}::uuid[]) group by 1`).map((x) => [x.id, Number(x.n)]));
  return {
    gone: names.filter((x) => x.part !== 'bases').map((x) => ({ title: tr(PARTS[x.part].one), name: x.name })),
    stays: names.filter((x) => x.part === 'bases').map((x) => ({ title: tr(PARTS.bases.one), name: x.name, rows: rows.get(x.id) ?? 0, path: x.path })),
    used: await usedIn(sql, p.file.steps.map((s) => actionId(p.code, s.id)), p.objects.filter((o) => o.part === 'processes').map((o) => o.id)),
  };
}
/** bases: адреса баз, которые человек попросил убрать вместе с модулем. Они уходят в корзину, откуда их можно вернуть. */
export async function remove(app: FastifyInstance, user: SessionUser, code: string, bases: string[]): Promise<void> {
  needKeeper(user);
  await together(app, user, async (tx) => {
    const [p] = await readPlugins(tx, code);
    if (!p || p.state === 'removed') throw bad('Такого модуля нет');
    const names = await openNames(tx);
    const own = p.objects.filter((o) => o.own).flatMap((o) => {
      const key = names.key(o.part, o.id);
      return key && !names.byKey(o.part, key)?.archived ? [{ ...o, path: `${o.part}.${key}` }] : [];
    });
    const wrong = bases.find((b) => !own.some((o) => o.part === 'bases' && o.path === b));
    if (wrong) throw bad(tr('«{path}» это не база модуля', { path: wrong }));
    const list = own.filter((o) => o.part !== 'bases' || bases.includes(o.path)).map((o) => o.path);
    if (list.length) {
      const doc = { version: 1, parts: {}, remove: list };
      const { plan } = await planConfig(app, user, doc, {});
      if (plan.problems.length) throw new AppError(422, 'problems', tr('Модуль не удаляется: {text}', { text: plan.problems[0].text }));
      if (plan.changes.length) await applyConfig(app, user, doc, { stamp: plan.stamp, source: 'file', label: tr('Удаление модуля «{name}»', { name: p.name }) });
    }
    await tx`delete from plugin_waits where plugin_id = ${p.id}`;
    await tx`delete from plugin_schedule where plugin_id = ${p.id}`;
    await tx`delete from plugin_secrets where plugin_id = ${p.id}`;
    await tx`delete from plugin_store where plugin_id = ${p.id}`;
    await tx`update plugin_runs set state = 'failed', error = ${tr('Модуль удалён')}, done_at = now() where plugin_id = ${p.id} and state = 'waiting'`;
    await tx`delete from secrets where name = any(${p.file.settings.filter((s) => s.kind === 'secret').map((s) => secretName(p.code, s.id))})`;
    if (typeof p.settings['@mcp'] === 'string') await tx`update connections set archived_at = now(), secret = null, client_secret = null, login = null, status = 'new', error = null where id = ${p.settings['@mcp']} and archived_at is null`;
    await tx`update api_keys set revoked_at = now(), revoked_by = ${user.id} where user_id = ${p.userId} and revoked_at is null`;
    await tx`update users set status = 'active' where id = ${p.userId} and status = 'blocked'`;
    if (p.userId) await setStatus(tx, user, p.userId, 'dismissed');
    // Роль агента больше никому не нужна. Базы, которые остались, помнят модуль: если его поставят снова, он продолжит с теми же данными.
    await tx`delete from user_roles where role_id = ${p.roleId}`;
    await tx`delete from roles where id = ${p.roleId}`;
    await tx`delete from plugin_objects where plugin_id = ${p.id} and (part <> 'bases' or object_id = any(${own.filter((o) => bases.includes(o.path)).map((o) => o.id)}))`;
    await tx`update plugins set state = 'removed', stopped = null, settings = '{}', rights = '{"rights": [], "hosts": []}', pending = null, role_id = null where id = ${p.id}`;
    await audit(tx, { userId: user.id, action: 'delete', entity: 'plugin', entityId: p.id, title: p.name, data: { removed: list } });
    await emit(tx, 'push', { userIds: 'all', topic: 'modules' });
    await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
    await announce(tx);
  });
  await refreshPlugins(app.sql);
}

export const objectLink = (part: string, id: string): string | null => LINKS[part]?.(id) ?? null;
