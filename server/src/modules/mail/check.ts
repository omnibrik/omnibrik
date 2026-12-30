// Кнопка «Проверить»: ящик отправляет настоящее письмо самому себе и ждёт его во входящих.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ImapFlow } from 'imapflow';
import { tr } from '@crm/shared/i18n';
import type { MailCheck } from '@crm/shared/mail';
import type { Sql } from '../../db.ts';
import { AppError } from '../../core/errors.ts';
import { accessOf, type Mailbox } from './boxes.ts';
import { explain, openImap } from './net.ts';
import { buildLetter, post } from './send.ts';

/** Сколько ждать письмо и как часто смотреть. Тесты укорачивают. */
export const patience = { wait: 45_000, step: 3000 };

export async function checkBox(sql: Sql, b: Mailbox): Promise<MailCheck> {
  accessOf(b);
  const said = (e: unknown) => (e instanceof AppError ? e.message : explain(e, { address: b.address, login: b.login, password: '' }, 'open').message);
  const messageId = `<check.${randomUUID()}@${b.address.split('@')[1]}>`;
  const text = tr('Это проверка почтового ящика в CRM. Письмо можно удалить.');
  let sent: MailCheck['sent'];
  try {
    await post(sql, b, b.address, await buildLetter(b, { to: b.address, subject: tr('Проверка почтового ящика'), text, html: `<p>${text}</p>`, messageId, auto: true }), false);
    sent = { ok: true, text: tr('Почтовый сервер принял письмо') };
  } catch (e) {
    sent = { ok: false, text: said(e) };
  }
  let received: MailCheck['received'] = null;
  if (b.imap) {
    let client: ImapFlow | undefined;
    try {
      client = await openImap(b.imap, accessOf(b));
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const until = Date.now() + (sent.ok ? patience.wait : 0);
        let found = false;
        while (!found && Date.now() < until) {
          await sleep(patience.step);
          found = ((await client.search({ header: { 'message-id': messageId } }, { uid: true })) || []).length > 0;
        }
        received = found ? { ok: true, text: tr('Письмо пришло и прочитано') } : sent.ok ? { ok: false, text: tr('Вход для приёма работает, но за {n} секунд письмо не пришло. Посмотрите папку «Спам» и проверьте ещё раз', { n: Math.round(patience.wait / 1000) }) }
          : { ok: false, text: tr('Вход для приёма работает, а письма нет, потому что оно не отправилось') };
      } finally {
        lock.release();
      }
      await client.logout().catch(() => {});
    } catch (e) {
      received = { ok: false, text: said(e) };
    } finally {
      client?.close();
    }
  }
  const ok = sent.ok && (!received || received.ok);
  const error = ok ? null : !sent.ok ? tr('Отправка. {text}', { text: sent.text }) : tr('Приём. {text}', { text: received!.text });
  await sql`update mailboxes set status = ${ok ? 'ok' : 'error'}, error = ${error}, checked_at = now(), ${ok ? sql`fails = 0, next_read_at = now()` : sql`fails = fails`} where id = ${b.id}`;
  return { sent, received };
}
