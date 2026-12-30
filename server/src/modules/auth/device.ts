// Устройство: случайная метка в куке браузера и то, что о нём известно.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { live, tr } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { newToken, tokenHash } from '../../core/security.ts';
import type { Db } from '../../db.ts';

const COOKIE = config.sandbox ? 'crm_copy_device' : 'crm_device';
export const cookieOptions = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.secureCookies };
export const agentOf = (req: FastifyRequest) => String(req.headers['user-agent'] ?? '').slice(0, 300);

/** Входил ли этот человек с этого браузера раньше. */
export async function deviceOf(db: Db, req: FastifyRequest, login: string): Promise<{ id: string; trustedAt: Date | null } | null> {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  const [d] = await db<{ id: string; trusted_at: Date | null }[]>`select d.id, d.trusted_at from signin_devices d join users u on u.id = d.user_id where d.token_hash = ${tokenHash(token)} and u.login = ${login}`;
  return d ? { id: d.id, trustedAt: d.trusted_at } : null;
}
/**
 * fresh: этот человек здесь впервые, а с других устройств уже входил.
 * Метка меняется при каждом входе: украденная копия или метка, которую браузеру подбросили, перестаёт действовать.
 */
export async function keepDevice(tx: Db, req: FastifyRequest, userId: string): Promise<{ id: string; token: string; fresh: boolean }> {
  const token = newToken();
  const old = req.cookies[COOKIE];
  if (old) await tx`update signin_devices set token_hash = ${tokenHash(token)} where token_hash = ${tokenHash(old)}`;
  const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from signin_devices where user_id = ${userId}`;
  const [d] = await tx<{ id: string; made: boolean }[]>`insert into signin_devices (user_id, token_hash, agent, ip) values (${userId}, ${tokenHash(token)}, ${agentOf(req)}, ${req.ip})
    on conflict (user_id, token_hash) do update set agent = excluded.agent, ip = excluded.ip, seen_at = now() returning id, xmax = 0 as made`;
  return { id: d.id, token, fresh: d.made && n > 0 };
}
export const giveDevice = (reply: FastifyReply, token: string) => reply.setCookie(COOKIE, token, { ...cookieOptions, maxAge: 400 * 86_400 });

const BROWSERS: [RegExp, string][] = live([[/YaBrowser/, 'Яндекс Браузер'], [/Edg(A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
const SYSTEMS: [RegExp, string][] = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'macOS'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']];
/** «Chrome, Windows» по строке браузера. */
export function deviceName(agent: string | null): string {
  const find = (list: [RegExp, string][]) => list.find(([r]) => r.test(agent ?? ''))?.[1];
  return [find(BROWSERS), find(SYSTEMS)].filter(Boolean).join(', ') || tr('Неизвестное устройство');
}
