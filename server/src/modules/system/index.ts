// Обновления, резервные копии и пожелания. Файлы миграций: 96x. Работу на сервере делает служба из папки deploy, здесь только просьбы к ней.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mark, told, tr } from '@crm/shared/i18n';
import { can, isAdmin } from '@crm/shared/rights';
import { BACKUP_ID, keptBackups, VERSION, type Job, type SystemView } from '@crm/shared/upgrade/system';
import { config } from '../../config.ts';
import { need, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit, everySecond, push } from '../../core/events.ts';
import { needOutside } from '../../core/outside.ts';
import { read } from '../../core/read.ts';
import { sameHash } from '../../core/security.ts';
import { needUrl } from '../connections/net.ts';
import { tellWhom } from './people.ts';
import './config-part.ts';
import './ops.ts';
import { MAX_RELEASE } from './release.ts';
import { managed, probeWord, systemBackups, systemFile, systemPast, whyOff } from './service.ts';
import { GITHUB, hub, loadSource, loadToken, placeOf, saveToken } from './source.ts';
import { addAsk, openAsks, systemIdle, systemTick } from './tick.ts';
import { ownVersion } from './version.ts';
import { keepPart, keepRelease, loadKnown, look, newest } from './versions.ts';
import { wishRoutes } from './wishes.ts';

coverRoutes(
  [{ op: 'system.look' }, 'POST /system/look'],
  [{ op: ['system.backup', 'system.rehearse', 'system.update', 'system.restore', 'system.back'] }, 'POST /system/asks'],
  [{ op: 'system.cancel' }, 'DELETE /system/asks/:id'],
  [{ human: mark('Файл выпуска CRM загружает человек: у агента такого файла нет, а новые версии он берёт по адресу выпусков.') }, 'POST /system/releases'],
  [{ human: mark('Удалить резервную копию может только человек: по ней восстанавливают систему после любой ошибки, в том числе после ошибки агента.') }, 'DELETE /system/backups/:id'],
  [{ part: 'updates' }, 'PUT /settings/system'],
  [{ op: 'wishes.create' }, 'POST /wishes'], [{ op: 'wishes.change' }, 'PATCH /wishes/:id'],
  [{ none: 'Готовит файл для скачивания и ничего не меняет. Агент читает то же через wishes.list.' }, 'POST /wishes/export'],
);

/** Самый большой кусок файла. Страница присылает меньшие: столько пропускает обычный прокси. */
const MAX_PART = 32 * 1024 * 1024;
/** Таймер службы срабатывает раз в 15 минут. Молчит втрое дольше: просьбы никто не читает. */
const ASLEEP = 45 * 60_000;
const jobView = (j: Job | null): SystemView['job'] => j && { ...j, error: j.error && told(j.error), report: j.report?.map((x) => ({ ok: x.ok, text: told(x.text) })) ?? null };
export const askSchema = z.object({
  kind: z.enum(['backup', 'rehearse', 'update', 'restore', 'back']), version: z.string().regex(VERSION, 'Номер версии вида 1.2.0').optional(), backup: z.string().regex(BACKUP_ID, 'Такой копии нет').optional(),
  /** Дождаться часов, выбранных для обновления. */
  night: z.boolean().default(false),
});

export default async function system(app: FastifyInstance): Promise<void> {
  const { sql } = app;
  everySecond(systemTick);
  app.addHook('onClose', systemIdle);
  const may = (req: FastifyRequest) => need(req, 'settings');
  const act = (req: FastifyRequest) => {
    needOutside();
    return may(req);
  };
  /** Из копии возвращаются прежние роли, пароли и деньги, поэтому одного права «Настройки» обычно мало. */
  const mayRestore = async (u: SessionUser) => isAdmin(u.access) || (await choiceOf(sql, 'restoreWho')) === 'settings';
  const needService = () => {
    if (!managed()) throw bad('На этом сервере нет службы обновлений, поэтому обновлять и делать копии приходится руками. Как её включить, написано на странице «Обновления и копии»');
  };

  app.get('/system', async (req): Promise<SystemView> => {
    const u = may(req);
    const [file, past, backups, known, release, source, token, asks] = await Promise.all([systemFile(), systemPast(), systemBackups(), loadKnown(sql), newest(sql, undefined, true), loadSource(sql), loadToken(sql), openAsks(sql)]);
    const { previous } = file ?? { previous: null };
    const [since] = previous && file ? await sql<{ requests: number; rows: number; operations: number }[]>`select (select count(*)::int from requests where created_at > ${file.since}) as requests, (select count(*)::int from rows where created_at > ${file.since}) as rows, (select count(*)::int from operations where created_at > ${file.since}) as operations` : [];
    const back = previous && backups.find((b) => b.id === previous.backup);
    const heard = new Set([file?.job, ...past].map((j) => j?.id));
    return {
      version: ownVersion().version, since: file?.since ?? null, managed: managed(), off: whyOff(), mayRestore: await mayRestore(u), asleep: !!file && Date.now() - Date.parse(file.seenAt) > ASLEEP && !(file.job && !file.job.result),
      // Заголовок прокси есть, а сервер ему не верит: у всех людей один адрес, и правила входа по сетям не работают.
      proxy: !!req.headers['x-forwarded-for'] && !config.trustProxy,
      source, repo: placeOf(source)?.repo ?? null, project: hub.repo, token: !!token, checkedAt: known.checkedAt ?? null, checkError: known.error ?? null, release,
      asks: asks.filter((a) => a.state !== 'cancelled' && !(a.state === 'sent' && heard.has(a.id))).map((a) => ({ id: a.id, kind: a.kind, version: a.version, backup: a.backup, at: a.at.toISOString(), by: a.by_name, state: a.state as 'waiting', error: a.error })),
      job: jobView(file?.job ?? null), past: past.filter((j) => j.kind !== 'backup').slice(0, 20).map(jobView),
      previous: previous && back ? { ...previous, at: back.at, since: since ? { ...since } : null } : null,
      backups: backups.map((b) => ({ ...b, tried: b.tried && { ...b.tried, error: b.tried.error && told(b.tried.error) }, away: b.away && { ...b.away, error: b.away.error && told(b.away.error) } })),
    };
  });
  /** Что установлено: по этому открытая вкладка узнаёт, что пора перечитать страницу. next: вышла новая версия, и этому человеку о ней сообщают. */
  app.get('/system/version', async (req) => {
    const u = req.user;
    const told = !config.sandbox && !!u && can(u.access, 'settings') && (await tellWhom(sql)).includes(u.id);
    const next = told ? await newest(sql, undefined, true) : null;
    return { version: ownVersion().version, next: next && { version: next.version, care: next.care, fix: next.fix } };
  });
  /** Самопроверка установки: какой адрес клиента видит CRM. Отвечает только тому, кто знает слово из папки службы, а оно есть лишь во время crm check. */
  app.get('/system/probe', { config: { public: true } }, async (req) => {
    const word = await probeWord();
    const given = String(req.headers['x-crm-probe'] ?? '');
    if (!word || !sameHash(Buffer.from(given), Buffer.from(word))) throw missing('Такого адреса нет');
    return { ip: req.ip };
  });

  app.post('/system/look', async (req) => {
    act(req);
    await look(sql);
    push('all', 'system');
    return { release: await newest(sql, undefined, true) };
  });
  app.post('/system/releases', { config: { fresh: true } }, async (req) => {
    const u = act(req);
    needService();
    // id есть: файл идёт кусками, это один из них. Нет: весь файл сразу.
    const q = read(z.object({ id: z.guid().optional(), at: z.coerce.number().int().min(0).max(MAX_RELEASE).default(0), last: z.enum(['0', '1']).default('1') }), req.query);
    const part = await req.file({ limits: { fileSize: q.id ? MAX_PART : MAX_RELEASE + 32 * 1024 * 1024 } });
    if (!part) throw bad('Выберите файл');
    const cut = () => part.file.truncated;
    const version = q.id ? await keepPart(q.id, q.at, q.last === '1', part.file, cut) : await keepRelease(part.file, cut);
    if (!version) return { version };
    await audit(sql, { userId: u.id, action: 'upload', entity: 'system', title: tr('Файл выпуска CRM {version}', { version }) });
    push('all', 'system');
    return { version };
  });

  // Свежий вход нужен даже для копии: просьбу к службе не должна отправить оставленная без присмотра вкладка.
  app.post('/system/asks', { config: { fresh: true } }, async (req) => {
    const u = act(req);
    needService();
    const b = read(askSchema, req.body);
    if ((b.kind === 'restore' || b.kind === 'back') && !(await mayRestore(u))) throw ruleSays(u.access, 'restoreWho', 'Восстановить систему из копии и вернуть прежнюю версию может только администратор');
    const by = { id: u.id, name: u.name };
    const file = await systemFile();
    const done = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('system:asks', 0))`;
      const [busy] = await tx`select 1 from system_asks where state in ('waiting', 'loading', 'sent') and kind <> 'forget' and created_at > now() - interval '2 days'`;
      if (busy || (file?.job && !file.job.result)) throw conflict('Служба уже занята или ждёт своего часа. Дождитесь её или отмените прошлую просьбу');
      if (b.kind === 'backup') return addAsk(tx, { kind: 'backup', by });
      if (b.kind === 'update' || b.kind === 'rehearse') {
        const r = await newest(tx, b.version);
        const other = r ? null : (await newest(tx, b.version, true))?.other;
        if (other) throw bad(tr('Этот выпуск собран для другой системы: {their}, а здесь {ours}', other));
        if (!r) throw bad(b.version ? tr('На версию {version} отсюда не перейти, или её файла нет', { version: b.version }) : 'Новой версии нет. Загрузите файл выпуска или выберите, откуда узнавать о новых версиях');
        return addAsk(tx, { kind: b.kind, version: r.version, night: b.night, by });
      }
      if (b.kind === 'back') {
        if (!file?.previous) throw bad('Прежней версии на сервере нет');
        return addAsk(tx, { kind: 'restore', backup: file.previous.backup, version: file.previous.version, by });
      }
      if (!b.backup || !(await systemBackups()).some((x) => x.id === b.backup)) throw missing('Такой копии нет');
      return addAsk(tx, { kind: 'restore', backup: b.backup, by });
    });
    push('all', 'system');
    return done;
  });
  app.delete('/system/asks/:id', async (req) => {
    const u = act(req);
    const { id } = read(z.object({ id: z.guid() }), req.params);
    const [a] = await sql<{ kind: string }[]>`update system_asks set state = 'cancelled' where id = ${id} and state in ('waiting', 'loading') returning kind`;
    if (!a) throw conflict('Отменить уже нельзя: служба начала работу или закончила её');
    await audit(sql, { userId: u.id, action: 'cancel', entity: 'system', entityId: id, title: tr('Просьба к службе обновлений') });
    push('all', 'system');
    return { ok: true };
  });
  app.delete('/system/backups/:id', { config: { fresh: true } }, async (req) => {
    const u = act(req);
    needService();
    const { id } = read(z.object({ id: z.string().regex(BACKUP_ID, 'Такой копии нет') }), req.params);
    const all = await systemBackups();
    if (!all.some((b) => b.id === id)) throw missing('Такой копии нет');
    if (keptBackups(all).includes(id)) throw bad('Три последние целые копии и три последние по расписанию удалить нельзя: по ним систему восстановят после любой ошибки');
    if ((await systemFile())?.previous?.backup === id) throw bad('По этой копии возвращаются к прежней версии. Она удалится сама, когда выйдет срок');
    await sql.begin((tx) => addAsk(tx, { kind: 'forget', backup: id, by: { id: u.id, name: u.name } }));
    return { ok: true };
  });

  app.put('/settings/system', async (req) => {
    const u = may(req);
    const { source, token } = read(z.object({ source: z.string().trim().max(1000).optional(), token: z.string().trim().max(500).regex(/^[\x21-\x7e]+$/, 'В ключе доступа только латинские буквы, цифры и знаки, без пробелов').nullable().optional() }), req.body);
    if (source && source !== GITHUB) needUrl(source);
    await sql.begin(async (tx) => {
      const before = await loadSource(tx);
      if (token !== undefined) {
        await saveToken(tx, token);
        // Прежний отказ относился к прежнему ключу.
        await tx`delete from settings where key = 'system_known'`;
        await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: token ? tr('Ключ доступа к выпускам CRM вписан') : tr('Ключ доступа к выпускам CRM убран') });
      }
      if (source === undefined || before === source) return;
      await tx`insert into settings (key, value) values ('system', ${tx.json({ source })}) on conflict (key) do update set value = settings.value || excluded.value`;
      // Прежний адрес отвечал за другие выпуски.
      await tx`delete from settings where key = 'system_known'`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Откуда узнавать о новых версиях CRM'), data: { before, after: source } });
    });
    push('all', 'system');
    return { source: await loadSource(sql) };
  });
  wishRoutes(app);
}
