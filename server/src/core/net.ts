// Сетевые адреса: подходит ли адрес под список сетей.
import { BlockList, isIP } from 'node:net';

/** 127.0.0.1, 10.0.0.0/8 или 2001:db8::/32. null: это не адрес. */
export function network(raw: string): { net: string; bits: number; kind: 'ipv4' | 'ipv6' } | null {
  const [net, bits, rest] = raw.trim().split('/');
  const kind = isIP(net);
  const max = kind === 4 ? 32 : 128;
  const n = bits === undefined ? max : /^\d{1,3}$/.test(bits) ? Number(bits) : NaN;
  return kind && rest === undefined && n >= 0 && n <= max ? { net, bits: n, kind: kind === 4 ? 'ipv4' : 'ipv6' } : null;
}
export function ipAllowed(ips: string[], raw: string): boolean {
  if (!ips.length) return true;
  // Так Node записывает обычный IPv4, если сервер слушает и IPv6.
  const ip = raw.replace(/^::ffff:(?=\d+\.)/i, '');
  const kind = isIP(ip);
  if (!kind) return false;
  const list = new BlockList();
  for (const x of ips) {
    const n = network(x);
    if (n) list.addSubnet(n.net, n.bits, n.kind);
  }
  return list.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}
