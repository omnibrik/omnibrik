// Письма от имени системы: коды входа, приглашения и уведомления. Договор для остальных модулей лежит в core/mailer.ts.
import { randomUUID } from 'node:crypto';
import { isLang, mark, tr, type Lang } from '@crm/shared/i18n';
import { plainToHtml, type MyMail } from '@crm/shared/mail';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import { config } from '../../config.ts';
import { codeNote, contactOf, registerCodeSender } from '../../core/codes.ts';
import { AppError } from '../../core/errors.ts';
import { noticeCarriers } from '../../core/events.ts';
import { inLang } from '../../core/lang.ts';
import { readyLetter, setMailCarrier, type ReadyLetter, type SystemLetter } from '../../core/mailer.ts';
import { outside } from '../../core/outside.ts';
import type { Db, Sql } from '../../db.ts';
import { loadMail, systemBox, type Mailbox } from './boxes.ts';
import { MailError } from './net.ts';
import { buildLetter, post } from './send.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Пишет человеку сразу. Такие письма предел в час не останавливает: без кода человек не войдёт. */
async function sendNow(sql: Sql, address: string, l: ReadyLetter, box?: Mailbox | null): Promise<void> {
  const b = box ?? (await systemBox(sql));
  if (!b) throw new MailError(tr('Ящик для писем системы не выбран'));
  const button = l.link ? `<p style="margin:20px 0"><a href="${esc(l.link.url)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#1a56b8;color:#fff;text-decoration:none;font-weight:600">${esc(l.link.name)}</a></p>` : '';
  const mime = await buildLetter(b, {
    to: address, subject: l.subject, auto: true, messageId: `<sys.${randomUUID()}@${b.address.split('@')[1]}>`,
    text: [...l.text, ...(l.link ? [`${l.link.name}: ${l.link.url}`] : [])].join('\n\n'), html: l.text.map(plainToHtml).join('\n') + button,
  });
  await outside(sql, { kind: 'mail', to: address, title: l.subject, body: [...l.text, ...(l.link ? [`${l.link.name}: ${l.link.url}`] : [])].join('\n\n') }, () => post(sql, b, address, mime, false), () => null);
}
const failed = () => new AppError(502, 'send', 'Письмо не отправилось. Выберите другой способ или обратитесь к администратору');

setMailCarrier({
  ready: async (db) => !!(await systemBox(db)),
  async send(sql, address, letter) {
    await sendNow(sql, address, letter).catch((e) => {
      // Ни адреса, ни текста письма в журнале нет: в нём бывает код входа.
      console.error(tr('Письмо системы:'), e instanceof MailError ? e.message : tr('неизвестная ошибка'));
      throw failed();
    });
  },
});

registerCodeSender({
  id: 'email', contact: 'email', name: mark('Код на почту'),
  ready: async (db) => !!(await systemBox(db)),
  addressOf: (db, user) => contactOf(db, user.id, 'email'),
  async send(sql, { address, text }) {
    // Код только внутри письма: тему видно на закрытом экране телефона.
    await sendNow(sql, address, { subject: tr('Код подтверждения'), text: [text, await codeNote(sql)], link: null }).catch((e) => {
      console.error(tr('Письмо с кодом:'), e instanceof MailError ? e.message : tr('неизвестная ошибка'));
      throw failed();
    });
  },
});

// ——— Уведомления ———

/** Сколько ждать, прежде чем писать: за это время человек мог всё прочитать в CRM, а несколько уведомлений соберутся в одно письмо. */
const GATHER = 60;
noticeCarriers.push(async (db, ids) => {
  await db`insert into mail_jobs (user_id, notification_id, next_at) select n.user_id, n.id, now() + make_interval(secs => ${GATHER}) from notifications n join mail_notices m on m.user_id = n.user_id and n.kind = any(m.kinds)
    where n.id = any(${ids}::uuid[])`;
});
export async function myMail(db: Db, userId: string): Promise<MyMail> {
  const [m] = await db<{ kinds: NoticeKind[] }[]>`select kinds from mail_notices where user_id = ${userId}`;
  return { address: await contactOf(db, userId, 'email'), kinds: m?.kinds ?? [], ready: !!(await systemBox(db)) };
}

interface Notice {
  text: string;
  phrase: Parameters<typeof tr>[0] | null;
  link: string | null;
  kind: NoticeKind;
}
/** О чём уведомление, без имён, сумм и названий: письмо лежит на чужом сервере и видно на закрытом экране. */
async function gist(db: Db, n: Notice): Promise<string> {
  const name = n.kind === 'system' ? tr('Важное сообщение о вашей работе в системе') : tr(NOTICES[n.kind] ?? NOTICES.system);
  const [, what, id] = /^\/(requests|tasks)\/([0-9a-f-]{36})/.exec(n.link ?? '') ?? [];
  const [r] = !id ? [] : what === 'tasks' ? await db<{ no: number }[]>`select r.no from tasks t join requests r on r.id = t.request_id where t.id = ${id}` : await db<{ no: number }[]>`select no from requests where id = ${id}`;
  return r ? tr('{name}, заявка № {no}', { name, no: r.no }) : name;
}
async function noticeLetter(db: Db, userId: string, ids: string[]): Promise<{ address: string; letter: ReadyLetter } | null> {
  const address = await contactOf(db, userId, 'email');
  const [u] = await db<{ lang: string | null }[]>`select lang from users where id = ${userId} and status = 'active'`;
  const list = await db<(Omit<Notice, 'phrase'> & { phrase: { text: string; params?: Record<string, string | number> } | null })[]>`select text, phrase, link, kind from notifications where id = any(${ids}::uuid[]) and read_at is null order by created_at`;
  if (!address || !u || !list.length) return null;
  const { details } = await loadMail(db);
  const lang: Lang | null = isLang(u.lang) ? u.lang : null;
  const url = (link: string | null) => new URL(link ?? '/', config.publicUrl).href;
  const lines: string[] = [];
  for (const n of list.slice(0, 30)) lines.push(details ? inLang(lang, () => (n.phrase ? tr(n.phrase.text, n.phrase.params) : n.text)) : await inLang(lang, () => gist(db, n as never)));
  return inLang(lang, () => {
    const foot = tr('Какие уведомления приходят письмом, вы выбираете в личном кабинете, раздел «Уведомления».');
    if (list.length === 1) return { address, letter: { subject: details ? tr(NOTICES[list[0].kind] ?? NOTICES.system) : lines[0], text: [lines[0], foot], link: { name: tr('Открыть'), url: url(list[0].link) } } };
    return { address, letter: { subject: tr('{n} {n|новое уведомление|новых уведомления|новых уведомлений}', { n: list.length }), text: [...lines.map((l, i) => `${l}\n${url(list[i].link)}`), foot], link: { name: tr('Открыть CRM'), url: url('/') } } };
  });
}

// ——— Очередь ———

const PAUSES = [60, 300, 1800, 7200, 21_600];
interface Job {
  id: number;
  user_id: string | null;
  notification_id: string | null;
  address: string | null;
  letter: (SystemLetter & { lang?: Lang | null }) | null;
  attempts: number;
}
let working: Promise<void> | null = null;
/** Ждёт начатую отправку: нужна тестам и остановке сервера. */
export const systemIdle = async (): Promise<void> => void (await working);

async function sendJobs(sql: Sql, box: Mailbox): Promise<void> {
  for (let i = 0; i < 20; i++) {
    // Все уведомления одного человека уходят одним письмом.
    const jobs = await sql<Job[]>`with first as (select id, user_id, notification_id from mail_jobs where next_at <= now() and (busy_until is null or busy_until < now()) order by next_at limit 1 for update skip locked),
      mine as (select j.id from mail_jobs j, first f where j.id = f.id or (f.notification_id is not null and j.notification_id is not null and j.user_id = f.user_id and (j.busy_until is null or j.busy_until < now())))
      update mail_jobs j set busy_until = now() + interval '5 minutes', attempts = attempts + 1 from mine where j.id = mine.id returning j.*`;
    if (!jobs.length) return;
    const ids = jobs.map((j) => j.id);
    const [one] = jobs;
    try {
      const ready = one.letter ? await readyLetter(sql, one.user_id ? { userId: one.user_id } : { address: one.address!, lang: one.letter.lang }, one.letter) : await noticeLetter(sql, one.user_id!, jobs.map((j) => j.notification_id!));
      if (ready) await sendNow(sql, ready.address, ready.letter, box);
      await sql`delete from mail_jobs where id = any(${ids}::bigint[])`;
    } catch (e) {
      const why = e instanceof MailError ? e : null;
      if (!why) console.error(tr('Письмо системы:'), e);
      const tries = Math.max(...jobs.map((j) => j.attempts));
      const pause = PAUSES[tries - 1];
      if (why?.final || pause === undefined) {
        console.error(tr('Письмо системы не отправлено: {message}', { message: why?.message ?? tr('неизвестная ошибка') }));
        await sql`delete from mail_jobs where id = any(${ids}::bigint[])`;
      } else await sql`update mail_jobs set busy_until = null, next_at = now() + make_interval(secs => ${pause}), error = ${why?.message ?? tr('неизвестная ошибка')} where id = any(${ids}::bigint[])`;
      if (why?.login) return;
    }
  }
}
let cleaned = 0;
export async function systemMailTick(sql: Sql): Promise<void> {
  if (working) return;
  const [due] = await sql`select 1 from mail_jobs where next_at <= now() and (busy_until is null or busy_until < now()) limit 1`;
  if (due) {
    const box = await systemBox(sql);
    if (box) working = sendJobs(sql, box).catch((e) => console.error(tr('Письма системы:'), e)).finally(() => (working = null));
  }
  if (cleaned > Date.now() - 3_600_000) return;
  cleaned = Date.now();
  // Ящика не было двое суток: старая новость человеку уже не нужна.
  await sql`delete from mail_jobs where created_at < now() - interval '2 days'`;
}
