// Обход: служба просыпается от просьбы CRM или по часам, доделывает начатое, выполняет просьбы, делает копию и убирает лишнее.
import { readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import { readBridgeAsk, type BridgeAsk } from '@crm/shared/upgrade/bridges';
import { ASK_ID, BACKUP_ID, keptBackups, VERSION, type Ask, type Job } from '@crm/shared/upgrade/system';
import { z } from 'zod';
import type { SystemRules } from '../../server/src/modules/system/rules.ts';
import { adopt, dropBackups, outdated } from './backup.ts';
import { serveBridge, tendBridges, type BridgeHands } from './bridges.ts';
import { backup, repair, restore, tidyAfter, update } from './flow.ts';
import { openForeign, State, type Hands } from './hands.ts';

/** Просьбу пишет CRM, а её могли взломать: всё, чего нет в этом описании, служба не понимает. */
const ask = z.strictObject({
  id: z.string().regex(ASK_ID), kind: z.enum(['backup', 'rehearse', 'update', 'restore', 'forget']), file: z.string().regex(/^[\w.-]{1,120}\.tar$/).optional(), version: z.string().regex(VERSION).optional(), backup: z.string().regex(BACKUP_ID).optional(),
  auto: z.boolean().optional(), by: z.string().max(200).nullable(),
});
async function readAsk(path: string): Promise<Ask | BridgeAsk | null> {
  try {
    const file = await openForeign(path, 10_000);
    try {
      const raw = JSON.parse((await file.readFile()).toString('utf8')) as unknown;
      return readBridgeAsk(raw) ?? ask.parse(raw);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
async function serve(h: Hands, a: Ask, rules: SystemRules): Promise<Job | null> {
  const o = { id: a.id, by: a.by };
  if (a.kind === 'forget') {
    await forget(h, a.backup);
    return null;
  }
  if (a.kind === 'backup') return (await backup(h, rules, { ...o, kind: 'hand' })).job;
  if (a.kind === 'restore') return a.backup ? restore(h, { ...o, backup: a.backup, version: a.version }) : null;
  return a.file ? update(h, { ...o, file: resolve(h.paths.data, 'releases', a.file), only: a.kind === 'rehearse', auto: a.auto }) : null;
}

/** Последние копии служба не удалит, кто бы ни просил: взломанная CRM не должна уничтожить то, чем её восстановят. */
export async function forget(h: Hands, id: string | undefined): Promise<void> {
  const state = new State(h);
  const { previous } = await state.load();
  if (!id || keptBackups(await state.backups(), previous?.backup).includes(id)) return h.log(tr('Копию {id} служба оставила', { id: id ?? '' }));
  await dropBackups(h, [id]);
  await state.change(() => {});
}

export const loadRules = (h: Hands): Promise<SystemRules> => h.current().then((v) => h.run<SystemRules>(v, h.names.main, ['rules']));

export async function tend(h: Hands, bridges?: BridgeHands): Promise<void> {
  const state = new State(h);
  await state.change((s) => void (s.seenAt = new Date().toISOString()));
  const fixed = await repair(h);
  if (fixed?.result === 'broken') return;
  await tidyAfter(h).catch((e) => h.log(String((e as Error).stack ?? e)));
  await adopt(h).catch((e) => h.log(String((e as Error).stack ?? e)));
  if (bridges) await tendBridges(h, bridges).catch((e) => h.log(String((e as Error).stack ?? e)));
  let rules = await loadRules(h);

  const dir = resolve(h.paths.data, 'ask');
  const found = await Promise.all((await readdir(dir).catch(() => [])).sort().map(async (name) => ({ name, a: await readAsk(resolve(dir, name)) })));
  // Мост это минуты, и его включения человек ждёт у экрана, а копия с обновлением бывают долгими.
  const last = (x: (typeof found)[number]) => Number(x.a?.kind !== 'bridge');
  for (const { name, a } of found.sort((x, y) => last(x) - last(y))) {
    // Просьба убирается до работы: иначе упавшая служба выполняла бы её снова и снова.
    await rm(resolve(dir, name), { force: true, recursive: true });
    if (!a || (a.kind === 'bridge' && !bridges)) {
      h.log(tr('Непонятная просьба: {name}', { name: name.slice(0, 80) }));
      continue;
    }
    if (a.kind === 'bridge') {
      await serveBridge(h, bridges!, a);
      continue;
    }
    if ((await serve(h, a, rules))?.result === 'broken') return;
    rules = await loadRules(h);
  }

  const list = await state.backups();
  if (rules.mayBackup && !list.some((b) => b.kind === 'daily' && dayOf(b.at, rules.timezone) === rules.today)) {
    // Неудача уже записана в работе и в backup.json, о ней CRM скажет сама. Повтор будет при следующем обходе, но не чаще раза в час.
    const { job } = await state.load();
    if (!(job?.kind === 'backup' && job.result === 'failed' && Date.now() - Date.parse(job.finishedAt!) < 3_600_000)) await backup(h, rules, { kind: 'daily' });
  }
  const now = await state.load();
  await dropBackups(h, outdated(await state.backups(), rules, now.previous?.backup ?? null));
  if (now.previous && !(await state.backups()).some((b) => b.id === now.previous!.backup)) await state.change((s) => void (s.previous = null));
  await state.change((s) => void (s.seenAt = new Date().toISOString()));
}
/** Число по часам компании: 2027-01-31. */
export const dayOf = (at: string, timezone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
