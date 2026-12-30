// Письма от имени системы: коды входа, приглашения, уведомления. Модуль mail вызывает setMailCarrier и сам решает, с какого ящика писать.
//   await sendSystemMail(sql, { userId }, { subject: phrase('…'), text: [phrase('…')], link: { name: phrase('Открыть'), url: '/tasks' } })   сразу, с ошибкой, если не ушло
//   await queueSystemMail(tx, { address }, letter)   вместе с транзакцией, с повторами. Коды и пароли сюда нельзя: очередь лежит в базе
import { isLang, told, type Lang, type Phrase } from '@crm/shared/i18n';
import { oneAddress } from '@crm/shared/mail';
import { config } from '../config.ts';
import type { Db, Sql } from '../db.ts';
import { contactOf } from './codes.ts';
import { AppError, bad } from './errors.ts';
import { inLang } from './lang.ts';

export interface SystemLetter {
  subject: Phrase | string;
  /** Абзацы. */
  text: (Phrase | string)[];
  /** Кнопка. url вида /tasks/<id> ведёт в CRM. */
  link?: { name: Phrase | string; url: string };
}
/** Сотруднику письмо уходит только на адрес, который он сам подтвердил, и на его языке. */
export type MailTo = { userId: string } | { address: string; lang?: Lang | null };
export interface ReadyLetter {
  subject: string;
  text: string[];
  link: { name: string; url: string } | null;
}
export interface MailCarrier {
  ready: (db: Db) => Promise<boolean>;
  /** Работает вне транзакции. Ошибка: AppError с понятным текстом. */
  send: (sql: Sql, address: string, letter: ReadyLetter) => Promise<void>;
}
let carrier: MailCarrier | null = null;
export const setMailCarrier = (c: MailCarrier): void => void (carrier = c);
/** Может ли система сейчас писать письма: пока нет, предлагать почту людям не нужно. */
export const mailReady = async (db: Db): Promise<boolean> => !!carrier && (await carrier.ready(db));

/** Готовит письмо на языке человека. null: писать некуда. */
export async function readyLetter(db: Db, to: MailTo, l: SystemLetter): Promise<{ address: string; letter: ReadyLetter } | null> {
  const address = 'userId' in to ? await contactOf(db, to.userId, 'email') : oneAddress(to.address);
  if (!address) return null;
  const [u] = 'userId' in to ? await db<{ lang: string | null }[]>`select lang from users where id = ${to.userId} and status = 'active'` : [{ lang: to.lang ?? null }];
  if (!u) return null;
  return {
    address,
    letter: inLang(isLang(u.lang) ? u.lang : null, () => ({ subject: told(l.subject), text: l.text.map((p) => told(p)), link: l.link ? { name: told(l.link.name), url: new URL(l.link.url, config.publicUrl).href } : null })),
  };
}
export async function sendSystemMail(sql: Sql, to: MailTo, letter: SystemLetter): Promise<void> {
  if (!carrier || !(await carrier.ready(sql))) throw new AppError(502, 'send', 'Почта системы не настроена. Ящик выбирает администратор в «Настройках», «Почта»');
  const ready = await readyLetter(sql, to, letter);
  if (!ready) throw bad('userId' in to ? 'У сотрудника нет подтверждённой почты' : 'Адрес почты записан неверно');
  await carrier.send(sql, ready.address, ready.letter);
}
/** db может быть транзакцией: письмо уйдёт, только если она завершится. */
export async function queueSystemMail(db: Db, to: MailTo, letter: SystemLetter): Promise<void> {
  const target = 'userId' in to ? { user_id: to.userId, address: null } : { user_id: null, address: oneAddress(to.address) };
  if (!target.user_id && !target.address) throw bad('Адрес почты записан неверно');
  await db`insert into mail_jobs ${db({ ...target, letter: db.json({ ...letter, lang: 'address' in to ? (to.lang ?? null) : null } as never) })}`;
}
