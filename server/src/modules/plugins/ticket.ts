// Билет: кто смотрит и какой объект открыт. По нему страница и сервер разработчика узнают человека, не видя его сеанса.
// Это обычный JWT HS256 с секретом подписи модуля, поэтому разработчик проверяет его любой библиотекой. Чужая подделка с тем же секретом сюда не пройдёт: у билета есть ещё отметка самой CRM.
import { createHmac, randomBytes } from 'node:crypto';
import { tr } from '@crm/shared/i18n';
import type { Subject } from '@crm/shared/plugin';
import { config } from '../../config.ts';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { AppError } from '../../core/errors.ts';
import { codeHash, openSecret, sameHash } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { plugin, type Live } from './store.ts';

/** Столько живёт билет. Страница, которую держат открытой, просит новый. */
export const TICKET_SECONDS = 300;
interface Claims {
  iss: string;
  aud: string;
  sub: string;
  name: string;
  lang: string;
  panel: string;
  /** Что открыто: строка, заявка или раздел. */
  kind: Subject['kind'];
  object: string | null;
  base: string | null;
  iat: number;
  exp: number;
  jti: string;
  own: string;
}
const json = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const HEAD = json({ alg: 'HS256', typ: 'JWT' });
const keyOf = (p: Live) => Buffer.from(openSecret(p.signSecret).replace(/^whsec_/, ''), 'base64');
const mac = (p: Live, text: string) => createHmac('sha256', keyOf(p)).update(text).digest();
const ownMark = ({ own: _, ...c }: Claims) => codeHash('module ticket', JSON.stringify([c.aud, c.sub, c.panel, c.kind, c.object, c.base, c.exp, c.jti])).toString('base64url');

export function giveTicket(p: Live, u: SessionUser, lang: string, panel: string, s: Subject): { ticket: string; until: string } {
  const iat = Math.floor(Date.now() / 1000);
  const claims: Claims = { iss: config.publicUrl, aud: p.code, sub: u.id, name: u.name, lang, panel, kind: s.kind, object: s.id, base: s.baseId ?? null, iat, exp: iat + TICKET_SECONDS, jti: randomBytes(12).toString('base64url'), own: '' };
  claims.own = ownMark(claims);
  const body = `${HEAD}.${json(claims)}`;
  return { ticket: `${body}.${mac(p, body).toString('base64url')}`, until: new Date(claims.exp * 1000).toISOString() };
}
const wrong = () => new AppError(401, 'ticket', tr('Билет не подошёл или его срок вышел. Обновите страницу'));
/** Права человека читаются заново: уволенному билет больше не служит, хотя срок ещё идёт. */
export async function openTicket(db: Db, raw: string): Promise<{ plugin: Live; viewer: SessionUser; panel: string; subject: Subject }> {
  const [head, body, sign, rest] = raw.split('.');
  if (head !== HEAD || !body || !sign || rest !== undefined || raw.length > 4000) throw wrong();
  let c: Claims;
  try {
    c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Claims;
  } catch {
    throw wrong();
  }
  const p = typeof c?.aud === 'string' ? plugin(c.aud) : undefined;
  if (!p || p.state !== 'on') throw wrong();
  if (!sameHash(mac(p, `${head}.${body}`), Buffer.from(sign, 'base64url')) || !sameHash(Buffer.from(ownMark(c)), Buffer.from(String(c.own)))) throw wrong();
  if (typeof c.exp !== 'number' || c.exp * 1000 <= Date.now() || c.iss !== config.publicUrl) throw wrong();
  const viewer = await loadUser(db, c.sub);
  if (!viewer) throw wrong();
  return { plugin: p, viewer, panel: c.panel, subject: { kind: c.kind, id: c.object, baseId: c.base } };
}
