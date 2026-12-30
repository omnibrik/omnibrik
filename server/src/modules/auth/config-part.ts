// Способы входа в документе настройки. Людей, их телефонов и ключей в нём нет: каждый настраивает своё сам.
import { z } from 'zod';
import { HIDDEN, isObj, same } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { CODE_KINDS, NO_RULE, SIGNIN_DEFAULT, WAY_KINDS, type RoleRule, type SigninSettings, type SmsService } from '@crm/shared/signin';
import { bad } from '../../core/errors.ts';
import { redact, redactHeader } from '../config/def-map.ts';
import { describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { loadSettings, ruleSchema, smsSchema } from './settings.ts';

const D = SIGNIN_DEFAULT;
const signin = z.object({
  ways: z.array(z.enum(WAY_KINDS)).default(D.ways).describe('Способы второго шага. app: приложение с кодами, key: ключ входа (Face ID, отпечаток, аппаратный ключ), sms, email, telegram: код приходит сообщением'),
  rules: z.record(z.string().regex(/^roles\.[a-z][a-z0-9_]*$/, 'Нужен адрес роли, например roles.lead'), ruleSchema.nullable()).default({}).describe('Правила ролей. Ключ это адрес роли, например roles.lead; null: правила нет. Если у человека несколько ролей, действуют требования каждой'),
  rememberDays: z.number().int().min(0).max(365).default(D.rememberDays).describe('Сколько дней помнить устройство. 0: второй шаг нужен при каждом входе'),
  sessionDays: z.number().int().min(1).max(365).default(D.sessionDays).describe('Самый долгий сеанс, дней'),
  idleMinutes: z.number().int().min(15).max(129_600).default(D.idleMinutes).describe('Выход без действий, минут'),
  keyLogin: z.boolean().default(D.keyLogin).describe('Вход по ключу без пароля'),
  recovery: z.array(z.enum(CODE_KINDS)).default(D.recovery).describe('Чем сотрудник сам восстанавливает пароль. Код приходит на подтверждённый адрес; пусто: только через администратора'),
  sms: smsSchema.nullable().default(D.sms).describe(later(() => tr('Сервис SMS. Сам секрет в документ не входит, только его имя; ключи, вписанные прямо в запрос, заменены на {HIDDEN}', { HIDDEN }))),
});
type Doc = z.infer<typeof signin>;

const cover = (s: SmsService): SmsService => ({ ...s, url: redact(s.url), body: redact(s.body), headers: s.headers.map((h) => ({ ...h, value: redactHeader(h) })) });
/** Скрытое в документе остаётся таким, какое уже есть в системе. */
function uncover(next: SmsService | null, old: SmsService | null): SmsService | null {
  if (!next || !JSON.stringify(next).includes(HIDDEN)) return next;
  if (old && same(cover(old), next)) return old;
  throw bad(tr('Сервис SMS: в запросе был ключ доступа, в документ он не входит. Положите ключ в секреты и впишите {{secret}} вместо {HIDDEN}', { HIDDEN }));
}

registerConfigPart<Doc>({
  tables: ['settings'], key: 'signin', title: mark('Способы входа'), single: true, cap: 'settings', needs: ['roles'], watch: ['/settings/signin'], rights: true,
  about: mark('Второй шаг входа, кому он обязателен, откуда и когда можно войти, сколько длится сеанс и как восстановить пароль.'),
  schema: signin as unknown as z.ZodType<Doc>,
  async read({ db, ref }) {
    const s = await loadSettings(db);
    const rules = Object.entries(s.rules).map(([id, r]) => [ref('roles', id), r] as const).filter(([key]) => key).sort(([a], [b]) => (a! < b! ? -1 : 1));
    return { ...s, rules: Object.fromEntries(rules), sms: s.sms && cover(s.sms) } as Doc;
  },
  diff({ before, after, name }) {
    const lines = describeProps(signin.shape, before, after, name, ['rules']);
    for (const key of new Set([...Object.keys(before.rules), ...Object.keys(after.rules)])) {
      const [a, b] = [before.rules[key] ?? NO_RULE, after.rules[key] ?? NO_RULE];
      if (!same(a, b)) lines.push(...describeProps(ruleSchema.shape, { ...a }, { ...b }, name).map((l) => `${name(key)}. ${l}`));
    }
    return lines.length ? [{ part: 'signin', path: 'signin', kind: 'change', title: tr('Способы входа'), lines }] : [];
  },
  async apply(ctx) {
    const { rules, sms, ...rest } = ctx.after;
    const old = await loadSettings(ctx.tx);
    const byId: Record<string, RoleRule> = {};
    for (const [key, r] of Object.entries(rules)) if (isObj(r)) byId[ctx.id(key)] = r as RoleRule;
    await ctx.call('PUT', '/settings/signin', { ...rest, rules: byId, sms: uncover(sms as SmsService | null, old.sms) } satisfies SigninSettings);
    const secret = sms?.secret;
    if (secret && !(await ctx.tx`select 1 from secrets where name = ${secret}`).length) ctx.warn('note', tr('Способы входа: добавьте секрет «{secret}», без него SMS отправляться не будут', { secret }), 'signin');
  },
});
