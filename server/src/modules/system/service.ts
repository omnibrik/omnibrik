// Разговор со службой обновлений: она пишет файлы в свою папку, CRM их читает, а просьбы кладёт в папку ask. Прав что-то поставить у CRM нет.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BridgeAsk } from '@crm/shared/upgrade/bridges';
import type { Ask, Backup, Job, SystemFile, SystemView } from '@crm/shared/upgrade/system';
import { config } from '../../config.ts';
import { swap } from '../../core/swap.ts';

/** Служба есть у рабочей системы, которую поставили командой crm или запустили через deploy/box.ts. */
export const managed = (): boolean => !!config.systemDir && !config.sandbox;
/** Почему службы нет. Причину называет тот, кто запустил CRM: deploy/box.ts. */
export const whyOff = (): SystemView['off'] => (managed() ? null : process.env.CRM_SYSTEM_OFF === 'tools' ? 'tools' : 'plain');
async function read<T>(name: string): Promise<T | null> {
  if (!managed()) return null;
  const text = await readFile(resolve(config.systemDir, name), 'utf8').catch(() => null);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
export const systemFile = (): Promise<SystemFile | null> => read<SystemFile>('state.json');
export const systemPast = async (): Promise<Job[]> => (await read<Job[]>('history.json')) ?? [];
export const systemBackups = async (): Promise<Backup[]> => (await read<Backup[]>('backups.json')) ?? [];
/** Когда файл состояния менялся: по этому видно, что пора его перечитать. */
export const systemStamp = async (): Promise<number> => (managed() ? stat(resolve(config.systemDir, 'state.json')).then((s) => s.mtimeMs, () => 0) : 0);
/** Одноразовое слово самопроверки. Есть только те секунды, пока хозяин сервера выполняет crm check. */
export const probeWord = (): Promise<string | null> => (managed() ? readFile(resolve(config.systemDir, 'probe'), 'utf8').then((x) => x.trim() || null, () => null) : Promise.resolve(null));

export const releasesDir = (): string => resolve(config.dataDir, 'releases');
export const releaseName = (version: string): string => `crm-${version}.tar`;
/** Файл появляется в папке целиком: служба просыпается, как только там что-то есть. */
export async function sendAsk(ask: Ask | BridgeAsk): Promise<void> {
  const dir = resolve(config.dataDir, 'ask');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = resolve(config.dataDir, `ask-${ask.id}.json`);
  await writeFile(temp, JSON.stringify(ask), { mode: 0o600 });
  await swap(temp, resolve(dir, `${ask.id}.json`));
}
