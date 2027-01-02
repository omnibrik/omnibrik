// Просьбы к службе мостов и всё, что CRM замечает сама: служба закончила работу, мост упал, вышла новая проверенная версия. Ставит и запускает служба, здесь только просят и рассказывают.
import { randomUUID } from 'node:crypto';
import { freemem } from 'node:os';
import { lang, phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import { formatInZone } from '@crm/shared/slots';
import { appLacks, beats, BRIDGE_LICENSE, BRIDGE_MEMORY, BRIDGE_PATIENCE, bridgeFor, bridgeIn, bridgeRefusal, BRIDGES, needsApp, type BridgeDo, type BridgeJob, type BridgeNet, type BridgesPage, type BridgeView } from '@crm/shared/upgrade/bridges';
import { tellAdmins } from '../../core/accounts.ts';
import { ifFree } from '../../core/bus.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad, conflict } from '../../core/errors.ts';
import { audit, emit, notify, push } from '../../core/events.ts';
import { companyZone } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { tellWhom } from '../system/people.ts';
import { systemRules } from '../system/rules.ts';
import { managed, sendAsk, systemFile } from '../system/service.ts';
import { appView, hasApp, layApp } from './app.ts';
import { bridgeList, dropAsk, dropPrograms, failed, here, keep, loadKnown, look, needProgram, type Known, type Wish } from './list.ts';
import { bridgesFile, bridgesOff, numbersIn, pulseOf } from './state.ts';

const PAGE = '/settings/channels';
const MINUTE = 60_000;
/** Сколько ждать, прежде чем беспокоить людей. Меняют это только проверки. */
export const patience = { down: 5 * MINUTE, service: 2 * 60 * MINUTE };
const nets = (): BridgeNet[] => [...numbersIn.keys()];
/** Название мессенджера для людей. */
const nameOf = (net: BridgeNet): Phrase => phrase(BRIDGES[net].name);
/** «Из Телеграма», «для Телеграма». */
const ofName = (net: BridgeNet): Phrase => phrase(BRIDGES[net].of ?? BRIDGES[net].name);
/** Когда мостов несколько, о каждой работе говорим, чей он. */
const about = (net: BridgeNet, text: Phrase): Phrase => (nets().length > 1 ? phrase('{name}. {text}', { name: nameOf(net), text }) : text);
const changed = (db: Db) => emit(db, 'push', { userIds: 'all', topic: 'messengers' });
const open = (w: Wish | undefined): w is Wish => !!w && w.stage !== 'failed';

// ——— Просьба ———

const TITLES: Record<BridgeDo, () => Phrase> = {
  install: () => phrase('Поставить программу моста'), update: () => phrase('Обновить программу моста'), back: () => phrase('Вернуть прежнюю версию программы моста'), start: () => phrase('Включить программу моста'),
  restart: () => phrase('Перезапустить программу моста'), stop: () => phrase('Остановить программу моста'), remove: () => phrase('Убрать программу моста'),
};
const said = (p: Phrase): string => tr(p.text, p.params);
async function needNoNumbers(tx: Db, net: BridgeNet): Promise<void> {
  if ((await numbersIn.get(net)!(tx)).all) throw bad(net === 'wa' ? 'Сначала отключите номера, которые работают через эту программу' : 'Сначала отключите аккаунты, которые работают через эту программу');
}
/** Ключи приложения убирают последними: без них мост после первой же остановки не поднимется, а вписать их обратно сможет не всякий. */
export async function needNoApp(tx: Db, net: BridgeNet): Promise<void> {
  if (bridgesFile()?.nets[net] || open((await loadKnown(tx)).nets[net]?.wish)) throw bad('Сначала уберите программу моста: без этих ключей она не работает');
  await needNoNumbers(tx, net);
}
/** С какого времени этот мост можно перезапустить снова: BridgeKind.pause. null: можно сейчас. Лежащий поднимают когда угодно. */
async function restsTill(net: BridgeNet): Promise<Date | null> {
  const { pause } = BRIDGES[net];
  const pulse = pause ? await pulseOf(net) : null;
  if (!pause || !beats(pulse)) return null;
  const till = new Date(Math.ceil((Date.parse(pulse.startedAt) + pause * MINUTE) / MINUTE) * MINUTE);
  return till.getTime() > Date.now() ? till : null;
}
/** Записывает просьбу. Службе она уйдёт после транзакции: операция не состоялась, и просьбы нет. */
export async function askBridge(tx: Db, o: { net: BridgeNet; do: BridgeDo; version?: string; by: Wish['by'] }): Promise<{ id: string; version: string | null }> {
  const off = bridgesOff();
  // Остановить и убрать можно и там, где мосты запретили уже после установки.
  if (off && !((off.id === 'closed' || off.id === 'password') && managed() && (o.do === 'stop' || o.do === 'remove'))) throw bad(off.text);
  const file = bridgesFile();
  const stands = file?.nets[o.net];
  const known = await loadKnown(tx);
  if (file?.job || Object.values(known.nets).some((x) => open(x?.wish))) throw conflict('Служба ещё занята прошлой просьбой о мосте. Дождитесь её');
  if (o.do === 'install' && stands) throw bad(tr('Мост уже стоит, версия {version}', { version: stands.version }));
  if (o.do !== 'install' && !stands) throw bad('Мост не поставлен');
  if ((o.do === 'update' || o.do === 'back') && !stands!.on) throw bad('Мост выключен. Сначала включите его');
  if (o.do === 'back' && !stands!.previous) throw bad('Прежней версии моста на сервере нет');
  // Списка может не быть: вернуться нужно и там, где интернета нет.
  if (o.do === 'back' && bridgeIn(await bridgeList(known), o.net, stands!.previous!)?.mark === 'stop') throw bad('Эту версию моста больше не ставят: с ней нашли неполадки');
  if (o.do === 'remove') await needNoNumbers(tx, o.net);
  const rest = o.do === 'restart' ? await restsTill(o.net) : null;
  if (rest) throw conflict(tr('Программа запущена недавно и работает. Перезапустить её можно с {time}: каждый запуск это новые запросы к сервису, а частые он не прощает', { time: formatInZone(rest.toISOString(), companyZone()) }));
  if (o.do === 'install' && needsApp(o.net) && !(await hasApp(tx, o.net))) throw bad(said(appLacks(o.net)));
  let version: string | null = null;
  if (o.do === 'install' || o.do === 'update') {
    const list = await bridgeList(known);
    const r = o.version ? bridgeIn(list, o.net, o.version) : bridgeFor(list, o.net, here(), stands?.version);
    if (!r && !o.version) throw bad(list ? tr('Проверенной версии, которую можно поставить, сейчас нет') : tr('Списка проверенных версий ещё нет. Нажмите «Проверить» и повторите'));
    const no = bridgeRefusal(r, here());
    if (no) throw bad(said(no));
    version = r!.version;
  }
  const wish: Wish = { id: randomUUID(), do: o.do, version, by: o.by, at: new Date().toISOString(), stage: version ? 'loading' : 'waits' };
  await keep(tx, (k) => {
    if (Object.values(k.nets).some((x) => open(x?.wish))) throw conflict('Служба ещё занята прошлой просьбой о мосте. Дождитесь её');
    k.nets[o.net] = { ...k.nets[o.net], wish };
  });
  await audit(tx, { userId: o.by?.id ?? null, action: 'ask_service', entity: 'system', entityId: wish.id, title: about(o.net, TITLES[o.do]()), data: { net: o.net, version } });
  await changed(tx);
  return { id: wish.id, version };
}
const setWish = (sql: Sql, net: BridgeNet, id: string, change: (w: Wish) => void) => atomic(sql, async (tx) => {
  await keep(tx, (k) => { const w = k.nets[net]?.wish; if (w?.id === id) change(w); });
  await changed(tx);
});
async function fail(sql: Sql, net: BridgeNet, w: Wish, why: Phrase): Promise<void> {
  await setWish(sql, net, w.id, (x) => void Object.assign(x, { stage: 'failed', error: why }));
  // Окно мастера могли уже закрыть.
  await notify(sql, w.by ? [w.by.id] : await tellWhom(sql), phrase('{what}: не вышло. {why}', { what: about(net, TITLES[w.do]()), why }), PAGE, 'system');
}
async function send(sql: Sql, net: BridgeNet, w: Wish): Promise<void> {
  try {
    if (w.version) await needProgram(sql, net, w.version);
    // Файл с ключами должен лежать раньше просьбы: служба берётся за неё сразу.
    if (needsApp(net)) await layApp(sql, net);
    await setWish(sql, net, w.id, (x) => void Object.assign(x, { stage: 'waits', sent: new Date().toISOString() }));
    await sendAsk({ id: w.id, kind: 'bridge', net, do: w.do, ...(w.version ? { version: w.version } : {}), by: w.by ? w.by.name.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) || null : null });
  } catch (e) {
    if (!(e instanceof AppError)) console.error(tr('Просьба к службе мостов:'), e);
    await fail(sql, net, w, failed(e));
  }
}

// ——— Что ответила служба ———

const DONE: Partial<Record<BridgeDo, (j: BridgeJob) => Phrase>> = {
  install: (j) => (j.net === 'wa' ? phrase('Программа моста поставлена. Теперь подключите номер: откройте страницу «Каналы» и покажите код телефону') : phrase('Программа моста поставлена. Теперь подключите аккаунт на странице «Каналы»')),
  update: (j) => phrase('Программа моста обновлена до версии {version}', { version: j.to ?? '' }),
  back: (j) => phrase('Программа моста вернулась к версии {version}', { version: j.to ?? '' }),
};
async function hear(sql: Sql): Promise<void> {
  const last = bridgesFile()?.last ?? {};
  for (const net of nets()) {
    const j = last[net];
    if (!j || (await loadKnown(sql)).nets[net]?.heard === j.id) continue;
    await atomic(sql, async (tx) => {
      const was = await keep(tx, (k) => {
        const n = (k.nets[net] ??= {});
        if (n.heard === j.id) return null;
        const { wish } = n;
        n.heard = j.id;
        if (wish && (wish.id === j.id || wish.stage === 'failed')) delete n.wish;
        return { wish: wish?.id === j.id ? wish : null };
      });
      // Сервер восстановили из копии: о прежних работах эта база не слышала, но рассказывать о них поздно.
      if (!was || Date.now() - Date.parse(j.finishedAt ?? j.startedAt) > 24 * 60 * MINUTE) return;
      await audit(tx, { userId: null, action: 'bridge', entity: 'system', title: about(net, TITLES[j.do]()), data: { net, ...(j.to || j.do === 'remove' ? { before: { version: j.from }, after: { version: j.to } } : { version: j.from }), result: j.result, by: j.by, ...(j.error ? { error: told(j.error) } : {}) } });
      const done = j.result === 'ok' ? DONE[j.do]?.(j) : phrase('{what}: не вышло. {why}', { what: TITLES[j.do](), why: j.error ?? '' });
      if (!done) return;
      const text = about(net, done);
      if (j.result !== 'ok') return void (await tellAdmins(tx, text));
      await notify(tx, was.wish?.by ? [was.wish.by.id] : await tellWhom(tx), text, PAGE, 'system');
    });
    // После неудачи скачанное остаётся для повтора. Мост убрали: повторять уже нечего.
    if (j.result === 'ok' && (j.do === 'install' || j.do === 'update' || j.do === 'remove')) await dropPrograms(net);
  }
}

// ——— Что заметила сама CRM ———

const fell = new Map<BridgeNet, number>();
/** Каким мост видят экраны: с какого времени работает и известна ли его память. Пусто: не работает. */
const shown = new Map<BridgeNet, string>();
/** Мост должен работать, а не работает. Или работает, но CRM молчала так долго, что часть сообщений потерялась. */
async function watch(sql: Sql): Promise<void> {
  const file = bridgesFile();
  const known = await loadKnown(sql);
  for (const net of nets()) {
    const pulse = await pulseOf(net);
    const due = !!file?.nets[net]?.on && !file.job && !bridgesOff();
    const k = known.nets[net] ?? {};
    const alive = beats(pulse);
    // Упал и поднялся между двумя взглядами: экран мог успеть показать «не работает», а другого повода обновиться у него не будет.
    const now = alive ? `${pulse.startedAt} ${pulse.memory > 0}` : '';
    if (shown.get(net) !== now) {
      shown.set(net, now);
      push('all', 'messengers');
    }
    if (!due || alive) {
      fell.delete(net);
      if (alive && k.down) await atomic(sql, (tx) => keep(tx, (x) => void delete x.nets[net]?.down));
    } else if (!fell.has(net)) fell.set(net, Date.now());
    else if (!k.down && Date.now() - fell.get(net)! >= patience.down) await atomic(sql, async (tx) => {
      await keep(tx, (x) => void ((x.nets[net] ??= {}).down = true));
      await tellAdmins(tx, phrase('Программа моста не работает: сообщения из {name} не приходят и не уходят. Откройте «Каналы» и перезапустите её', { name: ofName(net) }));
    });
    const silent = pulse?.signs.silent;
    if (silent && silent !== k.silent) await atomic(sql, async (tx) => {
      await keep(tx, (x) => void ((x.nets[net] ??= {}).silent = silent));
      await tellAdmins(tx, phrase('CRM не отвечала программе моста дольше {n} минут, и часть сообщений из {name} могла сюда не попасть. Посмотрите последние чаты в телефоне', { n: BRIDGE_PATIENCE, name: ofName(net) }));
    });
  }
  // Службы нет, или она старше этой CRM и такой просьбы не понимает.
  for (const net of nets()) {
    const w = known.nets[net]?.wish;
    if (w?.stage === 'waits' && w.sent && file?.job?.id !== w.id && file?.last[net]?.id !== w.id && Date.now() - Date.parse(w.sent) > patience.service) {
      await dropAsk(w.id);
      await fail(sql, net, w, phrase('Служба на сервере не взялась за работу. Проверьте её: на своём сервере sudo crm check, в Docker docker compose logs crm'));
    }
  }
}
/** Сказать о новой проверенной версии, об отозванной и, если компания разрешила, обновить. Об одном и том же второй раз не говорим. */
async function news(sql: Sql, mayUpdate: boolean): Promise<void> {
  const file = bridgesFile();
  const known = await loadKnown(sql);
  const list = await bridgeList(known);
  for (const net of nets()) {
    const now = file?.nets[net];
    if (!now || !list) continue;
    const r = bridgeIn(list, net, now.version);
    const next = bridgeFor(list, net, here(), now.version);
    const urgent = !!next?.urgent || r?.mark === 'stop';
    const say = r?.mark === 'stop' ? `${now.version} stop ${next?.version ?? ''}` : next && `${next.version}${urgent ? ' urgent' : ''}`;
    if (say && known.nets[net]?.told !== say) await atomic(sql, async (tx) => {
      const first = await keep(tx, (k) => { const n = (k.nets[net] ??= {}); return n.told !== say && !!(n.told = say); });
      if (!first) return;
      const params = { name: ofName(net), version: next?.version ?? now.version };
      if (urgent) await tellAdmins(tx, next ? phrase('Срочно обновите программу моста для {name} до версии {version}: с прежней связь может пропасть. Страница «Каналы»', params) : phrase('Версию {version} программы моста для {name} больше не ставят: с ней нашли неполадки. Подробности на странице «Каналы»', params));
      else await notify(tx, await tellWhom(tx), phrase('Проверена новая версия программы моста для {name}: {version}. Обновить её можно на странице «Каналы»', params), PAGE, 'system');
      await changed(tx);
    });
    // Ту, что уже не поставилась, система сама второй раз не пробует: решит человек.
    if (next && mayUpdate && now.on && known.nets[net]?.tried !== next.version && (await choiceOf(sql, 'bridgeUpdates'))) await atomic(sql, async (tx) => {
      await askBridge(tx, { net, do: 'update', version: next.version, by: null });
      await keep(tx, (k) => void ((k.nets[net] ??= {}).tried = next.version));
    }).catch((e) => { if (!(e instanceof AppError)) throw e; });
  }
}
/** Раз в десять минут: пора ли спросить о новых версиях. Как часто, компания ответила для обновлений CRM. */
async function lookAround(sql: Sql): Promise<void> {
  if (bridgesOff()) return;
  const rules = await systemRules(sql);
  const every = rules.look === 'day' ? 24 * 60 * MINUTE : rules.look === 'week' ? 7 * 24 * 60 * MINUTE : Infinity;
  // Неудача видна на странице, а если спрашивать негде, молчим и здесь.
  if (Date.now() - Date.parse((await loadKnown(sql)).checkedAt ?? '2000-01-01') > every) await look(sql).catch((e) => { if (!(e instanceof AppError)) throw e; });
  await news(sql, rules.mayUpdate);
}

let going: Promise<unknown> | null = null;
let seen = '';
/** Ключи приложений уже переложены из базы в файлы с этого запуска. */
let laid = false;
let next = { watch: 0, look: 0 };
/** Раз в секунду у дежурного процесса. */
export async function bridgesTick(sql: Sql): Promise<void> {
  if (!managed()) return;
  const now = Date.now();
  if (!laid) {
    laid = true;
    // Не вышло, например нет места: перед просьбой к службе попробуем ещё раз.
    for (const net of nets()) if (needsApp(net)) await layApp(sql, net).catch((e) => console.error(tr('Ключи приложения для моста не записались:'), e));
  }
  const file = bridgesFile();
  const stamp = JSON.stringify([file?.off, file?.job, file?.nets, file?.last]);
  if (stamp !== seen) {
    await hear(sql);
    seen = stamp;
    push('all', 'messengers');
  }
  if (now >= next.watch) {
    next = { ...next, watch: now + 10_000 };
    await watch(sql);
  }
  if (now >= next.look) {
    next = { ...next, look: now + 10 * MINUTE };
    void ifFree(sql, 'bridges-look', () => lookAround(sql)).catch((e) => console.error(tr('Новые версии мостов:'), e));
  }
  if (going) return;
  const wish = Object.entries((await loadKnown(sql)).nets).find(([, n]) => open(n?.wish) && !n.wish.sent) as [BridgeNet, { wish: Wish }] | undefined;
  if (wish) going = ifFree(sql, 'bridges-ask', () => send(sql, wish[0], wish[1].wish)).catch((e) => console.error(tr('Просьба к службе мостов:'), e)).finally(() => (going = null));
}
export const bridgesIdle = async (): Promise<void> => void (await going);
/** Для проверок: сделать сразу то, что обычно ждёт своей минуты. */
export const hurryBridges = (): void => { next = { watch: 0, look: 0 }; laid = false; };

// ——— Страница ———

/** Что происходит, одной фразой: остальное человек видит по шагам. */
async function sayWish(w: Wish, name: string): Promise<string> {
  if (w.stage === 'loading') return tr('CRM скачивает {name} у её авторов и сверяет с проверенной.', { name });
  return (await systemFile())?.job?.result === null ? tr('Служба на сервере занята копией или обновлением CRM. Как закончит, возьмётся за мост.') : tr('Передаём просьбу службе на сервере.');
}
const SAYS: Record<BridgeDo, () => string> = {
  install: () => tr('Служба ставит программу моста. Обычно это пара минут.'), update: () => tr('Служба обновляет программу моста. Связь вернётся сама, обычно за пару минут.'), back: () => tr('Служба возвращает прежнюю версию программы моста.'),
  start: () => tr('Служба включает программу моста.'), restart: () => tr('Служба перезапускает программу моста.'), stop: () => tr('Служба останавливает программу моста.'), remove: () => tr('Служба убирает программу моста с сервера.'),
};
async function viewOf(db: Db, net: BridgeNet, known: Known, list: Awaited<ReturnType<typeof bridgeList>>): Promise<BridgeView> {
  const file = bridgesFile();
  const [b, now, wish] = [BRIDGES[net], file?.nets[net], known.nets[net]?.wish];
  const pulse = await pulseOf(net);
  const works = beats(pulse);
  // Служба закончила, а CRM услышит об этом через секунду: до тех пор рассказ прежний, а не «передаём просьбу».
  const serving = file?.job?.net === net ? file.job : open(wish) && file?.last[net]?.id === wish.id ? file.last[net]! : null;
  const job: BridgeView['job'] = serving ? { do: serving.do, stage: serving.stage, text: SAYS[serving.do](), startedAt: serving.startedAt }
    : open(wish) ? { do: wish.do, stage: wish.stage as 'loading' | 'waits', text: await sayWish(wish, b.program), startedAt: wish.at } : null;
  const state = job ? 'busy' : !now ? 'none' : !now.on || bridgesOff()?.id === 'closed' ? 'off' : works ? 'on' : 'down';
  const r = now ? bridgeIn(list, net, now.version) : null;
  const next = bridgeFor(list, net, here(), now?.version ?? null);
  // К отозванной не возвращаются, и кнопки нет.
  const previous = now?.previous && bridgeIn(list, net, now.previous)?.mark !== 'stop' ? now.previous : null;
  const last = file?.last[net];
  // Запуск не удался, но мост потом поднялся сам: прежняя жалоба уже неправда.
  const stale = state === 'on' && last && ['install', 'start', 'restart'].includes(last.do);
  // Обновить не вышло, а с тех пор появилась другая версия: прежняя неудача уже не о ней.
  const old = last?.do === 'update' && next && next.version !== last.to;
  const fault = last && last.result !== 'ok' && last.error && !stale && !old ? last : null;
  const shown = r ?? (now ? null : next);
  const rest = state === 'on' ? await restsTill(net) : null;
  const near = !now && Object.keys(file?.nets ?? {}).some((n) => n !== net);
  return {
    net, channel: b.channel, program: { name: b.program, version: now?.version ?? next?.version ?? null, license: BRIDGE_LICENSE.name, licenseUrl: BRIDGE_LICENSE.url, home: b.home, source: shown?.source ?? null },
    state, version: now?.version ?? null, previous, memory: works && pulse.memory ? pulse.memory : null, ...(near ? { room: { free: Math.floor(freemem() / 1024 ** 2), usual: b.usual, most: BRIDGE_MEMORY } } : {}), ...(rest ? { rest: rest.toISOString() } : {}), job,
    error: wish?.stage === 'failed' ? told(wish.error ?? '') : fault && told(fault.error!),
    failed: wish?.stage !== 'failed' && fault && (fault.do === 'update' || fault.do === 'back') && fault.to ? { do: fault.do, version: fault.to, at: fault.finishedAt ?? fault.startedAt } : null,
    next: next && { version: next.version, date: next.date, bytes: next.files[here().arch!]!.size, urgent: next.urgent, why: next.why[lang()] ?? null },
    stopped: r?.mark === 'stop' ? (r.why[lang()] ?? tr('С ней нашли неполадки.')) : null, numbers: (await numbersIn.get(net)!(db)).all,
    ...(needsApp(net) ? { app: await appView(db, net) } : {}),
  };
}
export async function bridgesPage(db: Db): Promise<BridgesPage> {
  const known = await loadKnown(db);
  const list = await bridgeList(known);
  return { off: bridgesOff(), list: { no: list?.no ?? null, checkedAt: known.checkedAt ?? null, error: known.error ? told(known.error) : null }, bridges: await Promise.all(nets().map((net) => viewOf(db, net, known, list))) };
}
