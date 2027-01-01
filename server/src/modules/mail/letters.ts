// Чужое письмо на экране. Показывается отдельной страницей в закрытой рамке: без скриптов, без наших кук и без загрузки чего-либо с чужих серверов.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { marksToHtml, plainToHtml, type LetterView, type MailMark } from '@crm/shared/mail';
import { safeLink } from '@crm/shared/talk';
import { config } from '../../config.ts';
import type { SessionUser } from '../../core/access.ts';
import { missing } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { filesDir } from '../bases/files.ts';
import { addressCover } from '../guard/address.ts';
import { seesMessage } from '../talk/dialogs.ts';
import { imageKind } from './parse.ts';

/**
 * Главная защита это пустой sandbox и эта политика, а не чистка текста. Она стоит и на самом ответе:
 * если адрес откроют отдельной вкладкой, письмо останется таким же безвредным.
 */
export const policy = (images: boolean): string =>
  `sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:${images ? ' https: http:' : ''}; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;

/** Второй рубеж: из письма уходит всё, что само куда-то обращается. */
const tidy = (html: string): string => html
  .replace(/<(script|iframe|object|embed|applet|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<\/?(script|iframe|object|embed|applet|meta|link|base|form|input|button|textarea|select|frame|frameset|audio|video|source|track|portal)\b[^>]*>/gi, '')
  .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/(href|src|action|background)\s*=\s*(["']?)\s*(javascript|vbscript|data:text)[^"'\s>]*/gi, '$1=$2#');
/** Картинка остаётся, только если лежит внутри письма или человек разрешил чужие. Адрес нашего сервера не годится никогда: письмо не должно обращаться к CRM. */
const images = (html: string, allowed: boolean): string => html.replace(/\s(src|srcset|background|poster)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (all, name: string, raw: string) => {
  const value = raw.replace(/^["']|["']$/g, '').trim();
  if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(value)) return all;
  const url = allowed && /^(https?:)?\/\//i.test(value) && URL.canParse(value, 'https://x') ? new URL(value, 'https://x') : null;
  return url && url.host !== new URL(config.publicUrl).host ? all : ` data-off="${name}"`;
});
const REMOTE = /(?:\b(?:src|srcset|background|poster)\s*=\s*["']?\s*|url\(\s*["']?\s*|@import\s+["']?\s*)(?:https?:)?\/\//i;

interface Row {
  id: string; dialog_id: string; request_id: string | null; incoming: boolean; text: string; meta: { mail?: Partial<MailMark> & { marks?: string } }; channel: string; address: string; box: string | null;
  sender: string | null; recipients: string | null; copies: string | null; full_text: string | null; html: string | null; inline: Record<string, string> | null; notes: string[] | null;
}
async function open(db: Db, u: SessionUser, id: string): Promise<{ m: Row; dialog: boolean }> {
  const [m] = await db<Row[]>`select m.id, m.dialog_id, m.request_id, m.incoming, m.text, m.meta, c.channel, c.address, b.address as box, l.sender, l.recipients, l.copies, l.text as full_text, l.html, l.inline, l.notes
    from client_messages m join contacts c on c.id = m.contact_id left join mail_letters l on l.message_id = m.id left join mailboxes b on b.id::text = c.account where m.id = ${id} and c.channel = 'mail'`;
  const sees = m && (await seesMessage(db, u, m));
  if (!sees) throw missing('Такого письма нет, или оно вам не открыто');
  return { m, dialog: sees.dialog };
}
/** Наше письмо собирается из того же текста, из которого уходило. Секретов в нём нет: вместо них точки. */
const ours = (m: Row) => (m.meta.mail?.marks !== undefined ? marksToHtml(m.meta.mail.marks) : plainToHtml(m.text));

const unhtml = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
function linksIn(html: string): LetterView['links'] {
  const out = new Map<string, string>();
  for (const m of html.matchAll(/<a\b[^>]{0,2000}?\bhref\s*=\s*(?:"([^"]{1,2000})"|'([^']{1,2000})')[^>]{0,2000}>([\s\S]{0,2000}?)<\/a\s*>/gi)) {
    const url = safeLink(unhtml(m[1] ?? m[2]));
    if (url && !out.has(url)) out.set(url, unhtml(m[3]).slice(0, 100));
    if (out.size >= 20) break;
  }
  return [...out].map(([url, text]) => ({ url, text }));
}

export async function letterView(db: Db, u: SessionUser, id: string): Promise<LetterView> {
  const { m, dialog } = await open(db, u, id);
  const cover = await addressCover(db, u);
  // Адреса видит тот, кому открыт диалог, и с теми же точками, что в базе клиентов.
  const show = (list: string | null) => (dialog ? (list ?? '').split(', ').filter(Boolean).map((x) => (x === m.box ? x : cover.address('mail', x))).join(', ') : '');
  const html = m.incoming ? m.html : ours(m);
  return {
    subject: m.meta.mail?.subject ?? '', from: m.incoming ? show(m.address) : (m.box ?? ''), to: m.incoming ? show(m.recipients) : show(m.address), cc: show(m.copies), text: m.incoming ? (m.full_text ?? m.text) : m.text,
    html: !!html, remote: !!html && REMOTE.test(html), links: m.incoming && html ? linksIn(html) : [], doubt: !!m.meta.mail?.doubt, notes: m.notes ?? [],
  };
}

const MAX_INLINE = 6 * 1024 * 1024;
export async function letterPage(db: Db, u: SessionUser, id: string, withImages: boolean): Promise<string> {
  const { m } = await open(db, u, id);
  let html = m.incoming ? tidy(m.html ?? plainToHtml(m.full_text ?? m.text)) : ours(m);
  const inline = Object.entries(m.inline ?? {});
  if (inline.length) {
    const files = await db<{ id: string; path: string; size: number }[]>`select id, path, size from files where id = any(${inline.map(([, f]) => f)}::uuid[])`;
    let room = MAX_INLINE;
    for (const [cid, fileId] of inline) {
      const f = files.find((x) => x.id === fileId);
      if (!f || (room -= f.size) < 0) continue;
      const body = await readFile(resolve(filesDir(), f.path)).catch(() => null);
      const kind = body && imageKind(body);
      if (kind) html = html.replaceAll(`cid:${cid}`, `data:${kind};base64,${body.toString('base64')}`);
    }
  }
  html = images(html, withImages);
  return `<!doctype html><html><head><meta charset="utf-8"><title></title><style>html{background:#fff}body{margin:0;padding:12px;font:15px/1.5 system-ui,sans-serif;color:#1d1d1f;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`;
}
