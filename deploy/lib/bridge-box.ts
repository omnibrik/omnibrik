// Руки службы мостов в Docker: программой управляет постоянный процесс (box.ts), папки и права раздаёт помощник от root. Общей группы у CRM и моста нет, поэтому обе папки с сокетами стоят с битом setgid.
import { spawnSync } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { chmod, lchown, lstat, mkdir, open, readdir, rm, rmdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import { archOf, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { bad } from '../../server/src/core/errors.ts';
import { allows } from './bridge-files.ts';
import { readyBridge, type BridgeHands } from './bridges.ts';
import type { Box } from './box.ts';
import type { Door } from './box-hands.ts';
import type { Hands } from './hands.ts';

/** Папки сокетов. Сами они переживать перезапуск контейнера не должны. */
const RUN = '/run/crm-bridge';
const inContainer = (): boolean => existsSync('/.dockerenv') || existsSync('/run/.containerenv');

/** Через папку данных мост идёт к своему сокету, поэтому всё остальное в ней закрыто: файлы сотрудников и ключ шифрования ему не видны. */
export async function shutData(b: Box): Promise<void> {
  if (!b.bridge?.ids) return;
  for (const name of await readdir(b.data)) {
    const at = resolve(b.data, name);
    if (at === b.home || at === b.backups || at === resolve(b.data, 'bridge')) continue;
    // Папкой владеет CRM, поэтому ссылки не открываем: права достались бы чужому файлу.
    const file = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
    if (!file) continue;
    await file.chmod((await file.stat()).isDirectory() ? 0o700 : 0o600).finally(() => file.close());
  }
  await chmod(b.data, 0o1771);
}

/** Пароль базы из compose.yml опубликован вместе с программой. Мост работает в одной сети с базой, и с таким паролем взломанный мост прочёл бы её всю. Пустой и равный имени не лучше. */
const isOpenBase = (url: string): boolean => {
  const { username, password } = new URL(url);
  return ['', 'crm-only-inside', username].includes(decodeURIComponent(password));
};

/** Меняется только в проверках. */
export type BridgeBoxOptions = Pick<BridgeHands, 'fetch' | 'free' | 'run' | 'open' | 'waits'> & { sockets?: Partial<Record<BridgeNet, Partial<ReturnType<BridgeHands['at']>['door']>>> };
export function boxBridges(b: Box, h: Hands, door: Door, { sockets, ...o }: BridgeBoxOptions = {}): BridgeHands {
  const arch = archOf(process.arch);
  // Образ до мостов об их пользователе не знает, а без образа его и взять неоткуда.
  const off = !b.bridge ? (inContainer() ? 'image' : 'folder') : !allows(process.env.CRM_MESSENGERS) ? 'closed' : !arch ? 'arch' : isOpenBase(b.base) ? 'password' : null;
  /** Владелец раньше прав: смена владельца сняла бы setgid. */
  const folder = async (path: string, mode: number, uid = 0, gid = 0) => {
    await mkdir(path, { recursive: true, mode: 0o700 });
    if (!(await lstat(path)).isDirectory()) throw bad(tr('{path} это не папка. Проверьте сервер', { path }));
    if (b.bridge?.ids) await lchown(path, uid, gid);
    await chmod(path, mode);
  };
  const hands: BridgeHands = {
    ...o, off, arch, list: resolve(import.meta.dirname, '../files/bridges.json'),
    at(net) {
      const data = resolve(b.home, 'bridge-data', net);
      const crm = resolve(b.data, 'bridge', net);
      const ways = { bridge: `${RUN}/${net}/bridge.sock`, pulse: `${RUN}/${net}/pulse.json`, crm: resolve(crm, 'crm.sock'), needs: resolve(crm, 'needs.json'), ...sockets?.[net] };
      return { programs: resolve(b.home, 'bridges', net), data, before: `${data}.before`, seen: ways.crm, door: ways };
    },
    async setup(net) {
      const [own, crm] = [b.bridge?.ids, b.user];
      await shutData(b);
      await folder(resolve(b.home, 'bridge-data'), 0o711);
      await folder(resolve(b.home, 'bridge-data', net), 0o700, own?.uid, own?.gid);
      await folder(resolve(b.data, 'bridge'), 0o711);
      await folder(resolve(b.data, 'bridge', net), 0o2750, crm?.uid, own?.gid);
      if (sockets) return;
      await folder(RUN, 0o711);
      await folder(`${RUN}/${net}`, 0o2750, own?.uid, crm?.gid);
    },
    give: async (_net, path) => void (b.bridge?.ids && (await lchown(path, b.bridge.ids.uid, b.bridge.ids.gid))),
    async copy(from, to) {
      const r = spawnSync('/bin/cp', ['-a', '--', from, to], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`cp: ${r.stderr || String(r.error ?? '')}`);
    },
    async start(net) {
      await readyBridge(h, hands, net);
      await door(`bridge-start:${net}`);
    },
    stop: (net) => door(`bridge-stop:${net}`),
    // Что поднимать после перезапуска контейнера, box.ts видит сам в bridges.json.
    keep: async () => {},
    async forget(net) {
      const at = resolve(b.data, 'bridge', net);
      // Папкой данных владеет CRM и могла подставить вместо своей папки ссылку. Содержимое стираем от имени самой CRM: чужого ей не стереть и так. Сама папка к этому времени пуста.
      if (b.user) {
        spawnSync('/bin/rm', ['-rf', '--', at], b.user);
        await rmdir(at).catch(() => {});
      } else await rm(at, { recursive: true, force: true });
      if (!sockets) await rm(`${RUN}/${net}`, { recursive: true, force: true });
    },
    others: async () => [],
    logs: () => 'docker compose logs crm',
  };
  return hands;
}
