// Откуда открыли систему: с этого же компьютера или из частной сети. Сомнение решается в пользу «нет».
import { BlockList, isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { config } from '../../config.ts';

const inside = new BlockList();
for (const [net, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16]] as const) inside.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) inside.addSubnet(net, bits, 'ipv6');

export function isPrivate(raw: string): boolean {
  const ip = raw.replace(/^::ffff:(?=\d+\.)/i, '').split('%')[0];
  const kind = isIP(ip);
  return !!kind && inside.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}
/** Имя, которое открывается только у себя: localhost, адрес частной сети, компьютер в сети офиса. */
function isHomeName(host = ''): boolean {
  const name = host.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return isIP(name) ? isPrivate(name) : !!name && (!name.includes('.') || /\.(localhost|local|lan|internal|home\.arpa)$/.test(name));
}

const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-real-ip', 'x-forwarded-host', 'via', 'cf-connecting-ip', 'true-client-ip'];
export function isNear(req: FastifyRequest): boolean {
  // Сервер знает свой прокси: адрес человека настоящий.
  if (config.trustProxy) return isPrivate(req.ip);
  // Иначе прокси или Docker подставили бы вместо человека из интернета адрес самого сервера: верим, только если и открыт местный адрес.
  return isPrivate(req.ip) && isHomeName(req.headers.host) && !FORWARDED.some((h) => req.headers[h]);
}
