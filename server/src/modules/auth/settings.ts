// Что выбирает администратор: способы второго шага, кому он обязателен, откуда и когда можно войти.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { same } from '@crm/shared/config/doc';
import { phrase, tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { CODE_KINDS, isCodeKind, NO_RULE, WAY_KINDS, type RoleRule, type SigninPage, type SigninSettings, type SmsService, type WayKind } from '@crm/shared/signin';
import { read } from '../../core/read.ts';
import { need, type SessionUser } from '../../core/access.ts';
import { getSender } from '../../core/codes.ts';
import { bad, forbidden } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { ipAllowed } from '../../core/net.ts';
import { dateText, loadWorkdays, zoned } from '../engine/time.ts';
import { keysWork } from './keys.ts';
import { phoneSchema, sendSms } from './sms.ts';
import { loadSettings, parseSettings } from './store.ts';

export { loadSettings, parseSettings };
/** С какой даты этому человеку обязателен второй шаг. null: по желанию. */
export function secondSince(s: SigninSettings, roleIds: string[]): string | null {
  const dates = roleIds.map((r) => s.rules[r]).filter((r) => r?.second).map((r) => r.since ?? '2000-01-01');
  return dates.sort()[0] ?? null;
}

/** Почему способ сейчас не работает. null: работает. */
export async function whyNot(db: Db, kind: WayKind): Promise<string | null> {
  if (kind === 'app') return null;
  if (kind === 'key') return keysWork() ? null : tr('Ключам нужен адрес системы, который начинается с https://. Его задаёт переменная CRM_URL на сервере');
  if (await getSender(kind)?.ready(db)) return null;
  return { sms: tr('Сначала укажите ниже сервис, который отправляет SMS'), email: tr('Сначала подключите почтовый ящик'), telegram: tr('Сначала подключите Телеграм-бота') }[kind];
}

// ——— Проверка ———

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Укажите время');
export const ruleSchema = z.object({
  second: z.boolean().default(false).describe('Второй шаг обязателен'),
  since: z.iso.date('Укажите дату').nullable().default(null).describe('С какой даты обязателен второй шаг. ГГГГ-ММ-ДД: до неё люди настраивают его сами; null: сразу'),
  ips: z.array(z.string().trim().max(60).refine((x) => ipAllowed([x], x.split('/')[0]), 'Нужен адрес вида 203.0.113.7 или сеть 203.0.113.0/24')).max(50).default([]).describe('Из каких сетей можно войти. Адреса или сети; пусто: отовсюду. Администратора не касается'),
  hours: z.object({
    days: z.array(z.number().int().min(1).max(7)).min(1, 'Выберите хотя бы один день').transform((d) => [...new Set(d)].sort()).describe('Дни недели, 1 это понедельник'),
    from: time.describe('Начало, ЧЧ:ММ по часам компании'), to: time.describe('Конец, ЧЧ:ММ. Раньше начала: смена заканчивается на следующий день'),
  }).refine((h) => h.from !== h.to, 'Начало и конец совпадают').nullable().default(null).describe('В какие часы можно войти. null: в любое время. Администратора не касается'),
});
export const smsSchema = z.object({
  url: z.string().trim().max(2000).regex(/^https?:\/\/[^\s{}]+/i, 'Нужен адрес, который начинается с https://').describe('Адрес сервиса'),
  method: z.enum(['GET', 'POST']).default('POST').describe('Метод запроса'),
  headers: z.array(z.object({ name: z.string().trim().min(1, 'Напишите имя').max(100), value: z.string().max(2000) })).max(20).default([]).describe('Заголовки. В значениях работают {{phone}}, {{number}}, {{code}} и {{secret}}'),
  body: z.string().max(5000).default('').describe('Тело запроса. {{phone}}: номер с плюсом, {{number}}: только цифры, {{code}}: код, {{secret}}: значение секрета. Значения формы пишутся как есть, система сама их кодирует'),
  secret: z.string().trim().max(60).nullable().default(null).describe('Имя секрета из настроек. Само значение в настройку не входит'),
  wrong: z.string().max(200).default('').describe('Признак ошибки. Если этот текст есть в ответе сервиса, SMS не принята'),
}).refine((s) => `${s.url}${s.body}`.includes('{{code}}'), { message: 'Вставьте {{code}} туда, где должен быть код', path: ['body'] })
  .refine((s) => /\{\{(phone|number)\}\}/.test(`${s.url}${s.body}`), { message: 'Вставьте {{phone}} или {{number}} туда, где должен быть номер', path: ['body'] })
  .refine((s) => s.secret || !JSON.stringify([s.url, s.body, s.headers]).includes('{{secret}}'), { message: 'Выберите секрет: в запросе стоит {{secret}}', path: ['secret'] });
export const settingsSchema = z.object({
  ways: z.array(z.enum(WAY_KINDS)).transform((w) => WAY_KINDS.filter((k) => w.includes(k))),
  rules: z.record(z.guid(), ruleSchema),
  rememberDays: z.number().int().min(0).max(365, 'Не больше года'),
  sessionDays: z.number().int().min(1, 'Не меньше одного дня').max(365, 'Не больше года'),
  idleMinutes: z.number().int().min(15, 'Не меньше 15 минут').max(60 * 24 * 90, 'Не больше 90 дней'),
  keyLogin: z.boolean(),
  recovery: z.array(z.enum(CODE_KINDS)).transform((w) => CODE_KINDS.filter((k) => w.includes(k))),
  sms: smsSchema.nullable(),
});

/** После сохранения людям с обязательным вторым шагом должно остаться чем его пройти, иначе система закроется для всех. */
async function needWay(db: Db, s: SigninSettings, adminRoles: string[]): Promise<void> {
  const must = Object.entries(s.rules).filter(([, r]) => r.second).map(([id]) => id);
  if (!must.length) return;
  const working: WayKind[] = [];
  for (const kind of s.ways) if ((await whyNot(db, kind)) === null) working.push(kind);
  if (!working.length) throw bad('Второй шаг обязателен, но ни один способ не работает: войти не сможет никто. Включите приложение с кодами или снимите обязательность', { ways: 'Включите хотя бы один работающий способ' });
  if (must.some((r) => adminRoles.includes(r)) && !working.some((k) => k === 'app' || k === 'key')) {
    throw bad('Администратору нужен способ, который не зависит от чужих сервисов. Включите приложение с кодами или ключ входа', { ways: 'Включите приложение с кодами или ключ входа' });
  }
}

export async function saveSettings(tx: Db, u: SessionUser, patch: Partial<SigninSettings>): Promise<void> {
  await tx`select pg_advisory_xact_lock(715020)`;
  const before = await loadSettings(tx);
  const next: SigninSettings = { ...before, ...patch };
  const roles = await tx<{ id: string; name: string; is_admin: boolean }[]>`select id, name, is_admin from roles`;
  const admins = roles.filter((r) => r.is_admin).map((r) => r.id);
  // Правила удалённых ролей и правила без единого требования не хранятся.
  next.rules = Object.fromEntries(Object.entries(next.rules).filter(([id, r]) => roles.some((x) => x.id === id) && !same(r, NO_RULE)));
  if (!isAdmin(u.access)) {
    const rule = (s: SigninSettings, id: string): RoleRule => s.rules[id] ?? NO_RULE;
    if (admins.some((id) => !same(rule(before, id), rule(next, id)))) throw forbidden('Правила входа администратора меняет только администратор');
    const gone = before.ways.filter((w) => !next.ways.includes(w));
    const [used] = await tx`select 1 from signin_ways w join user_roles ur on ur.user_id = w.user_id where w.kind = any(${gone}) and ur.role_id = any(${admins}::uuid[]) limit 1`;
    if (used) throw forbidden('Этим способом входит администратор. Выключить его может только администратор');
  }
  if (same(before, next)) return;
  await tx`insert into settings (key, value) values ('signin', ${tx.json(next as never)}) on conflict (key) do update set value = excluded.value`;
  await needWay(tx, next, admins);
  await audit(tx, { userId: u.id, action: 'change', entity: 'signin', title: tr('Способы входа'), data: { before: forJournal(before), after: forJournal(next) } });
  await tellPeople(tx, before, next);
}
/** В адресе и теле запроса к сервису SMS мог остаться ключ, поэтому в журнал уходит только сам факт. */
const forJournal = ({ sms, rules, ...s }: SigninSettings) => ({ ...s, secondRoles: Object.entries(rules).filter(([, r]) => r.second).map(([id]) => id), limitedRoles: Object.entries(rules).filter(([, r]) => r.ips.length || r.hours).map(([id]) => id), sms: sms ? new URL(sms.url).host : null });

/** Кому второй шаг стал обязателен, узнают об этом сразу, а не у закрытой двери. */
async function tellPeople(tx: Db, before: SigninSettings, next: SigninSettings): Promise<void> {
  const today = zoned(new Date(), (await loadWorkdays(tx)).timezone).date;
  for (const [roleId, rule] of Object.entries(next.rules)) {
    const old = before.rules[roleId];
    if (!rule.second || (old?.second && old.since === rule.since)) continue;
    const people = await tx<{ id: string }[]>`select u.id from users u join user_roles ur on ur.user_id = u.id where ur.role_id = ${roleId} and u.status = 'active' and u.kind = 'person'
      and not exists (select 1 from signin_ways w where w.user_id = u.id and w.confirmed_at is not null and w.kind = any(${next.ways}))`;
    const text = rule.since && rule.since > today ? phrase('С {date} для входа понадобится второй шаг. Настройте его заранее, это две минуты', { date: dateText(rule.since) }) : phrase('Для входа теперь нужен второй шаг. Настройте его сейчас, это две минуты');
    await notify(tx, people.map((p) => p.id), text, '/me/security');
  }
}

export default async function settings(app: FastifyInstance) {
  const { sql } = app;

  app.get('/settings/signin', async (req): Promise<SigninPage> => {
    need(req, 'settings');
    const s = await loadSettings(sql);
    const ways: SigninPage['ways'] = [];
    for (const kind of WAY_KINDS) {
      // Модуля, который доставляет такие коды, в системе ещё нет: показывать нечего.
      if (isCodeKind(kind) && !getSender(kind)) continue;
      const why = await whyNot(sql, kind);
      ways.push({ kind, why: why && tr(why) });
    }
    const roles = await sql<SigninPage['roles']>`select r.id, r.name, r.color, r.is_admin as admin, count(u.id) as people, count(u.id) filter (where exists (select 1 from signin_ways w where w.user_id = u.id and w.confirmed_at is not null and w.kind = any(${s.ways}))) as ready
      from roles r left join user_roles ur on ur.role_id = r.id left join users u on u.id = ur.user_id and u.status = 'active' and u.kind = 'person' group by r.id order by r.position, r.name`;
    return { settings: s, ways, roles: [...roles], ip: req.ip, timezone: (await loadWorkdays(sql)).timezone };
  });
  app.put('/settings/signin', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    const b = read(settingsSchema.partial(), req.body);
    await sql.begin((tx) => saveSettings(tx, u, b));
    return { ok: true };
  });

  /** Настоящая отправка: проверяет сервис ещё до сохранения. Код в этом сообщении ничего не открывает. */
  app.post('/settings/signin/sms', { config: { fresh: true } }, async (req) => {
    need(req, 'settings');
    const b = read(z.object({ phone: phoneSchema, service: smsSchema }), req.body);
    return sendSms(sql, b.service as SmsService, b.phone, '123456');
  });
}
