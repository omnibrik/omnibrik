// Руки службы мостов на Ubuntu: свой пользователь, своя служба systemd, свои папки. Сам ход работы в bridges.ts.
import { lchown, readFile, readlink, realpath, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import { archOf, BRIDGES, type BridgeNet } from '@crm/shared/upgrade/bridges';
import { allows, bridgeName, bridgeUnit, bridgeUser, dnsOf, siteConf } from './bridge-files.ts';
import { bridgesOn, type BridgeHands } from './bridges.ts';
import type { Finding } from './check.ts';
import { OPT, TOOL, userOf, VAR, type Site } from './files.ts';
import { put } from './hands.ts';
import { crmHears, knock, READY } from './knock.ts';
import { bridgesFile, folder, forgetIds, idsOf, listSites, quiet, sh, systemctl } from './linux.ts';

const HOME = '/var/lib/crm-bridge';
const RUN = '/run/crm-bridge';
const dropIn = (site: string, net: BridgeNet): string => `/etc/systemd/system/${bridgeUnit(site, net)}.d`;

export function bridgeHands(s: Site): BridgeHands {
  const arch = archOf(process.arch);
  const user = (net: BridgeNet) => bridgeUser(s.name, net);
  const data = (net: BridgeNet) => `${HOME}/${bridgeName(s.name, net)}`;
  const give: BridgeHands['give'] = async (net, path) => lchown(path, (await idsOf(user(net))).uid, (await idsOf(userOf(s.name))).gid);
  return {
    off: !allows(s.extra.CRM_MESSENGERS) ? 'closed' : arch ? null : 'arch', arch, give,
    list: resolve(import.meta.dirname, '../files/bridges.json'),
    at(net) {
      const run = `${RUN}/${bridgeName(s.name, net)}`;
      const crm = `${VAR}/${s.name}/data/bridge/${net}`;
      return { programs: `${OPT}/bridges/${net}`, data: data(net), before: `${data(net)}.before`, seen: '/run/crm-hs/crm.sock', door: { bridge: `${run}/bridge.sock`, pulse: `${run}/pulse.json`, crm: `${crm}/crm.sock`, needs: `${crm}/needs.json` } };
    },
    async setup(net) {
      if (!(await quiet('/usr/bin/id', ['-u', user(net)]))) await sh('/usr/sbin/useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', data(net), '--shell', '/usr/sbin/nologin', user(net)]);
      const [own, crm] = [await idsOf(user(net)), await idsOf(userOf(s.name))];
      await folder(HOME, 0o755);
      await folder(data(net), 0o700, { uid: own.uid, gid: crm.gid });
      // Папку сокета CRM делает служба, а сам сокет и список запретов в ней держит CRM.
      for (const [path, mode] of [['', 0o700], [`/${net}`, 0o750]] as const) await folder(`${VAR}/${s.name}/data/bridge${path}`, mode, crm);
      await folder(dropIn(s.name, net), 0o755);
      // Шаблон службы кладёт и обновление CRM, но то обновление, с которым мосты появились, делала ещё прежняя команда: она о нём не знает.
      const unit = 'crm-bridge@.service';
      const files = [[`/etc/systemd/system/${unit}`, await readFile(resolve(import.meta.dirname, '../files', unit), 'utf8')], [`${dropIn(s.name, net)}/site.conf`, siteConf(s.name, net, dnsOf(await readFile('/etc/resolv.conf', 'utf8').catch(() => '')))]];
      let changed = false;
      for (const [at, text] of files) {
        if ((await readFile(at, 'utf8').catch(() => '')) === text) continue;
        await put(at, text, 0o644);
        changed = true;
      }
      if (changed) await systemctl('daemon-reload');
    },
    copy: async (from, to) => void (await sh('/usr/bin/cp', ['-a', '--', from, to])),
    async start(net) {
      await quiet('/usr/bin/systemctl', ['reset-failed', bridgeUnit(s.name, net)]);
      await systemctl('start', bridgeUnit(s.name, net)).catch((e) => {
        console.error((e as Error).message);
        throw new Error(tr('Служба моста не запустилась. Журнал: crm logs {name} {net}', { name: s.name, net }));
      });
    },
    stop: async (net) => void (await systemctl('stop', bridgeUnit(s.name, net))),
    keep: async (net, on) => void (await systemctl(on ? 'enable' : 'disable', bridgeUnit(s.name, net))),
    async forget(net) {
      await rm(dropIn(s.name, net), { recursive: true, force: true });
      // Папка лежит внутри папки CRM, а та могла подставить вместо неё ссылку. Стираем от имени самой CRM: чужого ей не стереть и так.
      await quiet('/usr/bin/rm', ['-rf', '--', `${VAR}/${s.name}/data/bridge/${net}`], { as: userOf(s.name) });
      await quiet('/usr/sbin/userdel', [user(net)]);
      forgetIds(user(net));
      await systemctl('daemon-reload');
    },
    logs: (net) => `sudo crm logs ${s.name} ${net}`,
    async outdated(net) {
      const pid = Number(await quiet('/usr/bin/systemctl', ['show', '-p', 'MainPID', '--value', bridgeUnit(s.name, net)]));
      // У каждой версии свой Node, поэтому по нему видно, из какой папки запущен присмотр.
      const node = pid ? await readlink(`/proc/${pid}/exe`).catch(() => null) : null;
      return !!node && !node.startsWith(`${await realpath(TOOL)}/`);
    },
    async others(net) {
      const near = (await listSites()).filter((x) => x.name !== s.name);
      return (await Promise.all(near.map((x) => bridgesFile(x.name)))).flatMap((f) => [f?.nets[net]?.version, f?.nets[net]?.previous, ...(f?.job?.net === net ? [f.job.from, f.job.to] : [])]).filter((v) => typeof v === 'string');
    },
  };
}

// ——— Вместе с самой CRM ———

/** Копию остановили или снова включили: после перезагрузки сервера мосты ведут себя так же. */
export async function keepBridges(site: string, on: boolean): Promise<void> {
  const s = await bridgesFile(site);
  const nets = on ? bridgesOn(s) : (Object.keys(s?.nets ?? {}) as BridgeNet[]);
  for (const net of nets) await quiet('/usr/bin/systemctl', [on ? 'enable' : 'disable', bridgeUnit(site, net)]);
}
/** Копию удаляют насовсем: вместе с ней уходят ключи её номеров. Программы остаются, пока они нужны соседям. */
export async function purgeBridges(s: Site): Promise<void> {
  const b = bridgeHands(s);
  const nets = (await bridgesFile(s.name))?.nets ?? {};
  for (const net of Object.keys(nets) as BridgeNet[]) {
    await quiet('/usr/bin/systemctl', ['disable', '--now', bridgeUnit(s.name, net)]);
    await b.forget(net);
    const { data, before, programs } = b.at(net);
    const used = await b.others(net);
    const extra = [nets[net]!.version, nets[net]!.previous].flatMap((v) => (v && !used.includes(v) ? [`${programs}/${v}`] : []));
    for (const path of [data, `${data}.old`, before, ...extra]) await rm(path, { recursive: true, force: true });
  }
}

/** Строка для crm bridge. Служба жива и тогда, когда сама программа стоит: присмотр ждёт CRM сколько угодно. code: ответ моста на READY. */
export const bridgeSays = (on: boolean, active: boolean, code: number): string => active ? (code === 200 ? tr('работает') : tr('запущен, но пока не отвечает')) : on ? tr('включён, но не работает') : tr('выключен');
/** Строки для crm check. Моста нет: и говорить не о чем. */
export async function checkBridges(s: Site): Promise<Finding[]> {
  const state = await bridgesFile(s.name);
  const out: Finding[] = [];
  for (const net of bridgesOn(state)) {
    const { door } = bridgeHands(s).at(net);
    const [name, version] = [BRIDGES[net].program, state!.nets[net]!.version];
    const [crm, bridge] = [await crmHears(door.crm), (await knock(door.bridge, READY)) === 200];
    out.push(bridge && crm ? { ok: true, text: tr('Мост {name} {version} работает и слышит CRM', { name, version }) }
      : { ok: false, text: bridge ? tr('Мост {name} работает, но CRM его не слушает', { name }) : tr('Мост {name} не отвечает', { name }), fix: tr('Журнал: crm logs {name} {net}', { name: s.name, net }) });
  }
  return out;
}
