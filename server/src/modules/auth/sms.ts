// Код по SMS: запрос в сервис, с которым договорилась компания.
import { mark, tr } from '@crm/shared/i18n';
import type { SmsService } from '@crm/shared/signin';
import { z } from 'zod';
import { contactOf, registerCodeSender } from '../../core/codes.ts';
import { AppError, bad } from '../../core/errors.ts';
import { outside } from '../../core/outside.ts';
import { openSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { fakeAnswer, sendHttp } from '../engine/http.ts';
import { loadSettings } from './store.ts';

export const phoneSchema = z.string().max(40).transform((x) => x.replace(/[\s().-]/g, '')).refine((x) => /^\+[1-9]\d{7,14}$/.test(x), 'Напишите номер с плюсом и кодом страны, например +1 202 555 01 23');

type Wrap = (text: string) => string;
/** Собирает запрос. Значения попадают туда, где стоят метки, и не могут изменить остальное. */
export function buildSms(s: SmsService, phone: string, code: string, secret: string) {
  const values: Record<string, string> = { phone, number: phone.slice(1), code, secret };
  const fill = (template: string, wrap: Wrap) => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name: string) => (Object.hasOwn(values, name) ? wrap(values[name]) : all));
  const plain: Wrap = (x) => x;
  const headers = s.headers.map((h) => {
    // Пара «имя:пароль» для Basic кодируется здесь, чтобы человеку не приходилось делать это самому.
    const basic = /^basic\s+\{\{\s*secret\s*\}\}$/i.test(h.value.trim()) && secret.includes(':');
    return { name: h.name, value: basic ? `Basic ${Buffer.from(secret).toString('base64')}` : fill(h.value, plain) };
  });
  const type = s.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
  const body = /form-urlencoded/i.test(type)
    ? s.body.split('&').map((pair) => {
        const at = pair.indexOf('=');
        return at < 0 ? encodeURIComponent(fill(pair, plain)) : `${encodeURIComponent(pair.slice(0, at).trim())}=${encodeURIComponent(fill(pair.slice(at + 1), plain))}`;
      }).join('&')
    : fill(s.body, /json/i.test(type) || /^\s*[[{]/.test(s.body) ? (x) => JSON.stringify(x).slice(1, -1) : plain);
  return { method: s.method, url: fill(s.url, encodeURIComponent), headers, body };
}

/** Ответ сервиса для администратора. Секрет из него вырезан: некоторые сервисы присылают его обратно. */
export async function sendSms(db: Db, s: SmsService, phone: string, code: string): Promise<{ ok: boolean; status: number; answer: string }> {
  let secret = '';
  if (s.secret) {
    const [x] = await db<{ value: Buffer }[]>`select value from secrets where name = ${s.secret}`;
    if (!x) throw bad(tr('Секрета «{name}» нет в настройках', { name: s.secret }), { secret: tr('Выберите секрет') });
    secret = openSecret(x.value);
  }
  const hidden = secret ? [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1), Buffer.from(secret).toString('base64')] : [];
  const hide = (t: string) => hidden.reduce((all, x) => all.replaceAll(x, '•••'), t);
  const call = buildSms(s, phone, code, secret);
  // Код в пробной копии виден: иначе проверить вход по SMS в ней нельзя.
  const { status, text } = await outside(db, { kind: 'sms', to: phone, title: tr('Код {code}', { code }), body: hide(`${call.method} ${call.url}\n\n${call.body ?? ''}`).trim() }, () => sendHttp(call), fakeAnswer);
  const answer = hide(text).slice(0, 500);
  return { ok: status >= 200 && status < 300 && !(s.wrong && text.includes(s.wrong)), status, answer };
}

registerCodeSender({
  id: 'sms', name: mark('Код по SMS'), contact: 'phone',
  async ready(db) {
    const { sms } = await loadSettings(db);
    return !!sms && (!sms.secret || (await db`select 1 from secrets where name = ${sms.secret}`).length > 0);
  },
  addressOf: (db, user) => contactOf(db, user.id, 'phone'),
  async send(sql, { address, code }) {
    const { sms } = await loadSettings(sql);
    const failed = () => new AppError(502, 'send', 'SMS не отправилась. Выберите другой способ или обратитесь к администратору');
    if (!sms) throw failed();
    const r = await sendSms(sql, sms, address, code).catch((e) => {
      console.error(tr('SMS с кодом:'), e instanceof AppError ? e.message : tr('неизвестная ошибка'));
      throw failed();
    });
    if (r.ok) return;
    console.error(tr('SMS с кодом: сервис ответил {status}. Проверьте его кнопкой «Проверить» в настройках входа', { status: r.status }));
    throw failed();
  },
});
