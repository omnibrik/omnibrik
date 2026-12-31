// Сотрудники: учётные записи, роли, отпуск, вход. Рамки те же, что в интерфейсе: никто не выдаст больше, чем может сам.
import { z } from 'zod';
import { mark, phrase, tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { config } from '../../../config.ts';
import { AppError, bad, conflict } from '../../../core/errors.ts';
import { notify } from '../../../core/events.ts';
import { registerOperation, type OperationContext } from '../../../core/operations.ts';
import { sealSecret } from '../../../core/security.ts';
import { choose, findTeam, isUuid, ref, refSchema, time, whoIs, type Named } from '../names.ts';

const STATUS = { active: mark('работает'), blocked: mark('вход закрыт'), dismissed: mark('уволен') } as const;
type Status = keyof typeof STATUS;
interface Person extends Named {
  login: string;
  status: Status;
  kind: string;
  team_id: string | null;
  admin: boolean;
}
const personInput = z.string().min(1).max(200).describe('Сотрудник: имя, логин или id');
const personUrl = (id: string) => `${config.publicUrl}/people?user=${id}`;
const all = (ctx: OperationContext) => ctx.sql<Person[]>`select u.id, u.name, u.login, u.login as key, u.status, u.kind, u.team_id, exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_admin) as admin from users u order by u.status, u.name`;
/** В отличие от findUser находит и тех, кому вход закрыт. */
export async function findPerson(ctx: OperationContext, wanted: string): Promise<Person> {
  const list = await all(ctx);
  const text = wanted.trim().toLowerCase();
  const working = list.filter((u) => u.status === 'active' && u.name.trim().toLowerCase() === text);
  // Тёзка, который уже не работает, не мешает назвать работающего просто по имени.
  return working.length === 1 && !list.some((u) => u.login === text) ? working[0] : choose(list, wanted, tr('Сотрудника «{name}» нет', { name: wanted }));
}
type Role = Named & { is_admin: boolean };
const rolesOf = async (ctx: OperationContext, names: string[]): Promise<Role[]> => {
  const list = await ctx.sql<Role[]>`select id, key, name, is_admin from roles order by position, name`;
  return [...new Map(names.map((n) => choose(list, n, tr('Роли «{name}» нет', { name: n }))).map((r) => [r.id, r])).values()];
};
/** Роли это права. Подключение без разрешения «Менять роли и права» выдаёт только роли, отмеченные «выдают при приёме». */
const granting = (ctx: OperationContext): OperationContext['call'] => (ctx.rights.extras.includes('roles') ? ctx.whole : ctx.call);

/** Готовый процесс заполнит карточку, выдаст оборудование и ничего не забудет, поэтому он предлагается первым. */
async function offerProcess(ctx: OperationContext, action: string, skip: boolean): Promise<void> {
  if (skip) return;
  const list = await ctx.sql<{ id: string; name: string }[]>`select p.id, p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and not p.is_block and jsonb_path_exists(v.def, '$.** ? (@.kind == "action" && @.action == $a)', jsonb_build_object('a', ${action}::text)) order by p.name`;
  const open = list.filter((p) => ctx.may('processes', p.id, 'read'));
  if (open.length) throw new AppError(409, 'process', tr('Для этого в компании есть процесс: {list}. Он сделает всё, что положено, и ничего не забудет. Запустите его: run requests.start. Если человек просит именно учётную запись, повторите со skip_process: true', { list: open.map((p) => tr('«{name}»', { name: p.name })).join(', ') }));
}
const skipProcess = z.boolean().default(false).describe('true: сделать напрямую, даже если для этого есть готовый процесс');

/** Пароль увидит только тот, кто отвечает за подключение, один раз и у себя на экране. В ответе операции его нет. */
async function keepPassword(ctx: OperationContext, u: { id: string; name: string; login: string }, password: string): Promise<string> {
  const { sql } = ctx;
  const [k] = isUuid(ctx.caller.via.id) ? await sql<{ owner_id: string }[]>`select owner_id from api_keys where id = ${ctx.caller.via.id}` : [];
  const viewer = k?.owner_id ?? ctx.caller.user.id;
  await sql`delete from password_slips where expires_at < now() or user_id = ${u.id}`;
  const [slip] = await sql<{ id: string }[]>`insert into password_slips (user_id, viewer_id, sealed) values (${u.id}, ${viewer}, ${sealSecret(password)}) returning id`;
  await notify(sql, [viewer], phrase('Временный пароль для {name}, логин {login}. Его можно посмотреть один раз', { name: u.name, login: u.login }), `/people/password/${slip.id}`);
  return `${config.publicUrl}/people/password/${slip.id}`;
}
const passwordAt = z.string().describe('Где временный пароль один раз посмотрит человек. Сам пароль агенту и программам не показывают: передайте человеку эту ссылку');

registerOperation({
  id: 'people.get', title: mark('Один сотрудник'), about: mark('Учётная запись целиком: логин, роли, команда, кого ведёт, отпуск и заместитель, открыт ли вход, есть ли второй шаг, сколько работы на руках.'), scope: 'people', kind: 'read',
  input: z.object({ person: personInput }), example: { person: 'Анна' },
  output: z.object({
    id: z.string().describe('id'), name: z.string().describe('Имя'), login: z.string().describe('Логин'), url: z.string().describe('Адрес карточки в CRM'), status: z.enum(['active', 'blocked', 'dismissed']).describe('active: работает, blocked: вход закрыт, dismissed: уволен'), agent: z.boolean().describe('Это ИИ-агент, а не человек'),
    team: refSchema.nullable().describe('Команда'), roles: z.array(refSchema).describe('Роли'), leads: z.array(refSchema).describe('Какие команды ведёт'),
    away: z.object({ from: z.string().describe('С'), until: z.string().describe('По'), substitute: refSchema.nullable().describe('Заместитель') }).nullable().describe('Отпуск: идёт или ближайший'), away_later: z.array(z.object({ from: z.string().describe('С'), until: z.string().describe('По'), substitute: refSchema.nullable().describe('Заместитель') })).describe('Следующие отпуска'), seenAt: time.nullable().describe('Последний вход'), newcomer: z.boolean().describe('Временный пароль ещё не сменил'),
    second: z.array(z.string()).describe('Какие способы второго шага входа настроены. Пусто: никаких'), tasks: z.number().describe('Открытых задач'), rows: z.number().describe('Выданных строк на руках'), mayChange: z.boolean().describe('Можно ли менять эту запись'),
  }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    const { users } = await ctx.whole<{ users: any[] }>('GET', '/users');
    const u = users.find((x) => x.id === p.id);
    const w = await ctx.whole<{ tasks: number; rows: number }>('GET', `/users/${p.id}/work`);
    const { ways } = await ctx.whole<{ ways: string[] }>('GET', `/users/${p.id}/signin`);
    const leads = await ctx.sql<{ id: string; name: string }[]>`select id, name from teams where lead_id = ${p.id} and archived_at is null order by name`;
    const roles = await ctx.sql<{ id: string; name: string }[]>`select id, name from roles where id = any(${u.roleIds}::uuid[]) order by position`;
    const names = await whoIs(ctx, [u.teamId, u.substituteId, ...u.awayLater.map((x: any) => x.substituteId)]);
    return {
      id: p.id, name: p.name, login: p.login, url: personUrl(p.id), status: p.status, agent: p.kind === 'agent', team: ref(names, u.teamId), roles: [...roles], leads: [...leads], away: u.awayFrom ? { from: u.awayFrom, until: u.awayUntil, substitute: ref(names, u.substituteId) } : null, away_later: u.awayLater.map((x: any) => ({ from: x.from, until: x.until, substitute: ref(names, x.substituteId) })),
      seenAt: u.seenAt ? new Date(u.seenAt).toISOString() : null, newcomer: u.newcomer, second: ways, tasks: Number(w.tasks), rows: Number(w.rows), mayChange: u.mayChange && ctx.may('people', '*', 'write'),
    };
  },
});

registerOperation({
  id: 'people.create', title: mark('Создать сотрудника'), about: mark('Новая учётная запись с ролями и командой. Логин возьмётся из имени. Временный пароль увидит человек по ссылке из ответа. Если в компании есть процесс приёма, сначала предложите его.'), scope: 'people', kind: 'write',
  words: mark('добавить нового сотрудника принять на работу нанять приём человека пользователя учётная запись аккаунт доступ add employee user hire'),
  input: z.object({ name: z.string().trim().min(1).max(200).describe('Имя и фамилия'), roles: z.array(z.string().min(1).max(200)).min(1).max(30).describe('Роли: названия или id'), team: z.string().max(200).optional().describe('Команда: название или id'), login: z.string().max(40).optional().describe('Логин латиницей. Без него возьмётся из имени'), skip_process: skipProcess }),
  example: { name: 'Анна Иванова', roles: ['Менеджер'], team: 'Продажи' },
  output: z.object({ id: z.string().describe('id сотрудника'), name: z.string().describe('Имя'), login: z.string().describe('Логин'), url: z.string().describe('Адрес карточки в CRM'), passwordAt }), trace: (out) => ({ user: out.id }),
  back: () => tr('Закрыть вход: write people.access с action: "close"'),
  run: async (q, ctx) => {
    await offerProcess(ctx, 'user.create', q.skip_process);
    const roles = await rolesOf(ctx, q.roles);
    if (roles.some((r) => r.is_admin)) ctx.effect('access');
    const team = q.team ? await findTeam(ctx, q.team) : null;
    const u = await granting(ctx)<{ id: string; login: string; password: string }>('POST', '/users', { name: q.name, roleIds: roles.map((r) => r.id), teamId: team?.id ?? null, ...(q.login ? { login: q.login } : {}) });
    return { id: u.id, name: q.name, login: u.login, url: personUrl(u.id), passwordAt: await keepPassword(ctx, { id: u.id, name: q.name, login: u.login }, u.password) };
  },
});

registerOperation({
  id: 'people.update', title: mark('Изменить сотрудника'), about: mark('Имя, логин, команда и роли. Меняет только присланное. roles заменяет весь набор ролей, add_roles и remove_roles добавляют и убирают отдельные.'), scope: 'people', kind: 'write',
  words: mark('перевести в другую команду дать роль забрать роль переименовать повысить права администратор move promote role'),
  input: z.object({
    person: personInput, name: z.string().trim().min(1).max(200).optional().describe('Новое имя'), login: z.string().max(40).optional().describe('Новый логин'), team: z.string().max(200).nullable().optional().describe('Команда: название или id. null: без команды'),
    roles: z.array(z.string().max(200)).min(1).max(30).optional().describe('Весь набор ролей: названия или id'), add_roles: z.array(z.string().max(200)).max(30).optional().describe('Добавить эти роли'), remove_roles: z.array(z.string().max(200)).max(30).optional().describe('Убрать эти роли'),
    card: z.literal(true).optional().describe('Завести карточку в базе «Сотрудники», если её ещё нет'),
  }),
  example: { person: 'Анна', team: 'Продажи', add_roles: ['Менеджер'] },
  output: z.object({ id: z.string().describe('id сотрудника'), name: z.string().describe('Имя'), before: z.object({ name: z.string().describe('Имя'), login: z.string().describe('Логин'), team: z.string().nullable().describe('Команда'), roles: z.array(z.string()).describe('Роли') }).describe('Как было') }), trace: (out) => ({ user: out.id }),
  back: (out) => tr('Вернуть как было: write people.update с input {input}', { input: JSON.stringify({ person: out.id, ...out.before }) }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    if (q.roles && (q.add_roles || q.remove_roles)) throw bad(tr('Пришлите что-то одно: roles целиком или add_roles и remove_roles'));
    const had = await ctx.sql<Role[]>`select r.id, r.key, r.name, r.is_admin from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${p.id} order by r.position`;
    const before = { name: p.name, login: p.login, team: p.team_id && ((await whoIs(ctx, [p.team_id])).get(p.team_id) ?? null), roles: had.map((r) => r.name) };
    let next: Role[] | null = q.roles ? await rolesOf(ctx, q.roles) : null;
    if (q.add_roles || q.remove_roles) {
      const gone = new Set((await rolesOf(ctx, q.remove_roles ?? [])).map((r) => r.id));
      next = [...had, ...(await rolesOf(ctx, q.add_roles ?? []))].filter((r, i, list) => !gone.has(r.id) && list.findIndex((x) => x.id === r.id) === i);
      if (!next.length) throw bad(tr('У сотрудника должна остаться хотя бы одна роль'));
    }
    if (next && next.some((r) => r.is_admin) !== p.admin) ctx.effect('access');
    const body = { ...(q.name ? { name: q.name } : {}), ...(q.login ? { login: q.login } : {}), ...(q.team === undefined ? {} : { teamId: q.team && (await findTeam(ctx, q.team)).id }), ...(next ? { roleIds: next.map((r) => r.id) } : {}) };
    if (!Object.keys(body).length && !q.card) throw bad(tr('Не сказано, что менять'));
    // Карточка создаётся в базе, а разрешение на базы у ключа отдельное.
    if (q.card) await ctx.whole('POST', `/users/${p.id}/card`);
    // Имя и логин администратора меняет только администратор, поэтому и здесь полные права нужны лишь для ролей.
    if (Object.keys(body).length) await (next ? granting(ctx) : ctx.call)('PATCH', `/users/${p.id}`, body);
    return { id: p.id, name: q.name ?? p.name, before };
  },
});

registerOperation({
  id: 'people.away', title: mark('Отпуск и заместитель'), about: mark('Указать отпуск сотрудника и кто его заменит: новые задачи пойдут заместителю. from: null отменяет отпуск. Заместителя можно назначить и без отпуска. how: "add" отмечает ещё одни дни и не трогает уже указанный отпуск, "cancel" убирает названные дни.'), scope: 'people', kind: 'write',
  words: mark('отпуск больничный заместитель заменить на время отсутствия vacation leave substitute'),
  input: z.object({ person: personInput, how: z.enum(['replace', 'add', 'cancel']).default('replace').describe('replace: вместо ближайшего отпуска, add: ещё один отпуск, cancel: в эти дни человек работает'), from: z.iso.date().nullable().describe('Первый день, ГГГГ-ММ-ДД. null: отпуска нет'), until: z.iso.date().nullable().default(null).describe('Последний день'), substitute: z.string().max(200).nullable().default(null).describe('Заместитель: имя, логин или id') }),
  example: { person: 'Анна', from: '2026-12-01', until: '2026-12-14', substitute: 'Иван' }, output: z.object({ id: z.string().describe('id сотрудника'), name: z.string().describe('Имя'), how: z.enum(['replace', 'add', 'cancel']).describe('Что сделано'), before: z.object({ from: z.string().nullable().describe('С'), until: z.string().nullable().describe('По'), substitute: z.string().nullable().describe('id заместителя') }).describe('Как было') }), trace: (out) => ({ user: out.id }),
  back: (out, q) => tr('Вернуть как было: write people.away с input {input}', { input: JSON.stringify(out.how === 'replace' ? { person: out.id, ...out.before } : { person: out.id, how: out.how === 'add' ? 'cancel' : 'add', from: q.from, until: q.until, substitute: out.before.substitute }) }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    const [was] = await ctx.sql<{ from: string | null; until: string | null; substitute: string | null }[]>`select away_from::text as "from", away_until::text as until, substitute_id as substitute from users where id = ${p.id}`;
    await ctx.call('PUT', `/users/${p.id}/away`, { how: q.how, from: q.from, until: q.from && q.until, substituteId: q.substitute && (await findPerson(ctx, q.substitute)).id });
    return { id: p.id, name: p.name, how: q.how, before: { ...was } };
  },
});

registerOperation({
  id: 'people.access', title: mark('Закрыть или открыть вход'), about: mark('close закрывает все входы сразу, задачи переходят заместителю или другим людям с той же ролью. open возвращает доступ с прежними ролями, в том числе уволенному. dismiss увольняет: если в компании есть процесс увольнения, сначала предложите его.'), scope: 'people', kind: 'write',
  words: mark('заблокировать уволить разблокировать увольнение закрыть доступ вернуть уволенного block dismiss fire'),
  input: z.object({ person: personInput, action: z.enum(['close', 'open', 'dismiss']).describe('close: закрыть вход, open: открыть, dismiss: уволить'), skip_process: skipProcess }), example: { person: 'Анна', action: 'close' },
  output: z.object({ id: z.string().describe('id сотрудника'), name: z.string().describe('Имя'), status: z.enum(['active', 'blocked', 'dismissed']).describe('Состояние') }), trace: (out) => ({ user: out.id, status: out.status }),
  back: (out) => (out.status === 'active' ? null : tr('Вернуть доступ: write people.access с action: "open". Переданные задачи останутся у новых исполнителей')),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    if (q.action === 'dismiss') await offerProcess(ctx, 'user.dismiss', q.skip_process);
    if (q.action === 'dismiss' || p.admin) ctx.effect('access');
    await ctx.call('POST', `/users/${p.id}/${{ close: 'block', open: 'return', dismiss: 'dismiss' }[q.action]}`);
    return { id: p.id, name: p.name, status: ({ close: 'blocked', open: 'active', dismiss: 'dismissed' } as const)[q.action] };
  },
});

registerOperation({
  id: 'people.reset', title: mark('Сбросить пароль или второй шаг'), about: mark('Для того, кто забыл пароль или потерял телефон. Все его входы закроются. Новый временный пароль увидит человек по ссылке из ответа. Себе так сбросить нельзя.'), scope: 'people', kind: 'write', effect: 'access',
  words: mark('забыл пароль не может войти потерял телефон двухфакторная второй фактор reset password 2fa'),
  input: z.object({ person: personInput, what: z.array(z.enum(['password', 'second'])).min(1).max(2).describe('password: новый временный пароль, second: убрать второй шаг входа, чтобы человек настроил его заново') }), example: { person: 'Анна', what: ['password'] },
  output: z.object({ id: z.string().describe('id сотрудника'), name: z.string().describe('Имя'), login: z.string().describe('Логин'), passwordAt: passwordAt.nullable() }), trace: (out, input) => ({ user: out.id, what: input.what }),
  run: async (q, ctx) => {
    const p = await findPerson(ctx, q.person);
    if (p.id === ctx.caller.user.id) throw conflict(tr('Свои пароль и второй шаг человек меняет только сам, в интерфейсе'));
    if (p.admin && !isAdmin(ctx.caller.user.access)) throw conflict(tr('Администратора может менять только администратор'));
    if (q.what.includes('second')) await ctx.whole('POST', `/users/${p.id}/signin/reset`);
    const made = q.what.includes('password') ? await ctx.whole<{ login: string; password: string }>('POST', `/users/${p.id}/password`) : null;
    return { id: p.id, name: p.name, login: p.login, passwordAt: made && (await keepPassword(ctx, p, made.password)) };
  },
});

registerOperation({
  id: 'teams.lead', title: mark('Назначить руководителя'), about: mark('Кто ведёт команду или отдел: он видит её заявки и строки и решает её вопросы. Сами команды и отделы создаются в настройке, раздел teams.'), scope: 'people', kind: 'write',
  words: mark('тимлид руководитель отдела начальник поставить главным lead manager'),
  input: z.object({ team: z.string().min(1).max(200).describe('Команда: название или id'), lead: z.string().max(200).nullable().describe('Руководитель: имя, логин или id. null: убрать') }), example: { team: 'Продажи', lead: 'Анна' },
  output: z.object({ id: z.string().describe('id команды'), name: z.string().describe('Команда'), lead: refSchema.nullable().describe('Руководитель'), before: refSchema.nullable().describe('Кто был') }), trace: (out) => ({ team: out.id, user: out.lead?.id ?? null }),
  back: (out) => tr('Вернуть: write teams.lead с lead: {name}', { name: out.before ? `"${out.before.name}"` : 'null' }),
  run: async (q, ctx) => {
    const t = await findTeam(ctx, q.team);
    const lead = q.lead ? await findPerson(ctx, q.lead) : null;
    const [was] = await ctx.sql<{ id: string; name: string }[]>`select u.id, u.name from teams t join users u on u.id = t.lead_id where t.id = ${t.id}`;
    await ctx.call('PATCH', `/teams/${t.id}`, { leadId: lead?.id ?? null });
    return { id: t.id, name: t.name, lead: lead && { id: lead.id, name: lead.name }, before: was ? { ...was } : null };
  },
});
