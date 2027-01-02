// Мост глазами CRM: где он, жив ли и что ему передать. Пути и ключи называет служба, CRM их не вычисляет. Пишет их deploy, см. shared/src/upgrade/bridges.ts.
import { readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import { BRIDGE_REQUESTS, BRIDGES_FILE, BRIDGES_OFF, type BridgeDoor, type BridgeNeeds, type BridgeNet, type BridgePulse, type BridgesFile, type BridgesOff } from '@crm/shared/upgrade/bridges';
import { config } from '../../config.ts';
import { putFile } from '../../core/swap.ts';
import type { Db } from '../../db.ts';
import { managed } from '../system/service.ts';

const seen = new Map<string, { stamp: string; value: unknown }>();
/** Файл службы. Читается заново, только когда поменялся: спрашивают о нём на каждом сообщении. null: файла нет. */
function written<T>(name: string): T | null {
  if (!managed()) return null;
  const at = resolve(config.systemDir, name);
  try {
    const s = statSync(at);
    const stamp = `${s.mtimeMs}:${s.size}:${s.ino}`;
    const known = seen.get(at);
    if (known?.stamp === stamp) return known.value as T;
    const value = JSON.parse(readFileSync(at, 'utf8')) as T;
    seen.set(at, { stamp, value });
    return value;
  } catch {
    return null;
  }
}
/** Вход к мосту. null: не поставлен, на этом сервере запрещён или это пробная копия. */
export const doorOf = async (net: BridgeNet): Promise<BridgeDoor | null> => (config.messengers === 'all' ? written<BridgeDoor>(`bridge-${net}.json`) : null);
/** Присмотр работает от того же пользователя, что и чужая программа, поэтому отметки о «Запросах» читаем как чужие: только время, записанное заново, и не больше, чем их бывает: разбор даты прощает и посторонние слова в скобках. */
function readPulse(text: string): BridgePulse {
  const p = JSON.parse(text) as BridgePulse;
  if (p.requests === undefined) return p;
  return { ...p, requests: (Array.isArray(p.requests) ? p.requests : []).filter((x) => typeof x === 'string' && Number.isFinite(Date.parse(x))).slice(-BRIDGE_REQUESTS).map((x) => new Date(x).toISOString()) };
}
/** null: мост не работает. Свежесть проверяет beats(). */
export async function pulseOf(net: BridgeNet): Promise<BridgePulse | null> {
  const door = await doorOf(net);
  return door && readFile(door.pulse, 'utf8').then(readPulse).catch(() => null);
}

/** Что рассказала о мостах служба: что стоит, чем она занята, можно ли здесь ставить. null: службы нет, или после обновления CRM она ещё не просыпалась. Без ожидания: этим же отвечает Channel.connect.obstacle. */
export const bridgesFile = (): BridgesFile | null => written<BridgesFile>(BRIDGES_FILE);
/** Коробка (deploy/lib/box.ts) держит своё внутри папки данных, служба Ubuntu рядом с ней. Коробка из прежнего образа после кнопки «Обновить» просыпается через 15 минут, и до того неизвестно, умеет ли образ мосты. */
const inBox = (): boolean => resolve(config.systemDir) === resolve(config.dataDir, 'system/state');
/** Почему здесь мост не поставить. null: можно. Последнее слово за службой: про образ, папку и процессор знает она. */
export function bridgesOff(): { id: BridgesOff; text: string } | null {
  const file = bridgesFile();
  const id: BridgesOff | null = config.sandbox ? 'copy' : config.messengers !== 'all' ? 'closed' : !managed() ? 'plain' : file ? file.off : inBox() ? 'checking' : null;
  return id && { id, text: config.messengers === 'off' && id === 'closed' ? tr('На этом сервере мессенджеры выключены. Так решил тот, кто его настраивал.') : BRIDGES_OFF[id] };
}
/** Чего не брать и сколько номеров должно вернуться после обновления. Файл заменяется целиком: служба не прочтёт половину. */
export async function tellBridge(net: BridgeNet, needs: BridgeNeeds): Promise<void> {
  const door = await doorOf(net);
  if (!door) return;
  await putFile(door.needs, JSON.stringify(needs), 0o600);
}
/** Сколько номеров у моста: считает тот модуль, который ведёт переписку. Сети, которой здесь нет, эта CRM ещё не умеет. */
export const numbersIn = new Map<BridgeNet, (db: Db) => Promise<{ all: number; online: number }>>();
