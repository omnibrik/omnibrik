// Что существует в системе прямо сейчас: для проверки процесса на сервере.
import { bringsAnswer, moves, unconfirmed, unseenFields } from '@crm/shared/ai';
import type { FieldDef } from '@crm/shared/fields';
import { told, tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import type { PublishWorld } from '@crm/shared/publish';
import { can, processGrant, type Access } from '@crm/shared/rights';
import { allSteps, requestFields } from '@crm/shared/tree';
import type { CalculatorDef } from '@crm/shared/calculator';
import { getAction } from '../../core/actions.ts';
import { companySql } from '../../core/access.ts';
import { firstChannels } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { companyFields } from '../../core/companies.ts';
import { toField } from '../../core/rows.ts';
import { openSecret, readable } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { config } from '../../config.ts';
import { aiState } from '../connections/ai.ts';
import { badKey } from '../engine/hook/sign.ts';
import { listServices, loadPermits } from '../connections/store.ts';
import { sendersFor } from '../mail/boxes.ts';
import { sightWorld } from '../guard/fields.ts';
import { paperInfos } from '../papers/world.ts';
import { channelsNow } from '../talk/ready.ts';
import { shutToAuthor } from './shut.ts';

export async function loadWorld(db: Db, access: Access, processId?: string): Promise<PublishWorld & { outputs: (id: string) => FieldDef[] | undefined }> {
  const bases = await db<{ id: string; key: string | null; name: string; title_field: string | null }[]>`select id, key, name, title_field from bases where archived_at is null`;
  const fields = await db`select * from fields where archived_at is null order by position, created_at`;
  const processes = await db<{ id: string; kind_id: string; name: string; created_by: string | null; def: ProcessDef }[]>`
    select p.id, p.kind_id, p.name, p.created_by, v.def from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null`;
  const drafts = await db<{ id: string; name: string }[]>`select id, name from processes where archived_at is null and published is null`;
  // Процесс не расширяет права автора: счёт компании, чьи финансы ему закрыты, он в шаг не поставит. Автору без права на операции откажет проверка самого права.
  const may = can(access, 'finance_operate') ? companySql(db, access, ['finance_operate'], db`company_id`) : db`true`;
  const accounts = await db<{ id: string; currency: string }[]>`select id, currency from accounts where archived_at is null and ${may}`;
  const our = await companyFields(db);
  const [ids] = await db<Record<'roles' | 'users' | 'teams' | 'categories' | 'secrets' | 'currencies' | 'sets', string[]>[]>`select
    array(select id::text from roles) as roles, array(select id::text from users where status = 'active') as users,
    array(select id::text from teams where archived_at is null) as teams, array(select id::text from categories where archived_at is null) as categories,
    array(select name from secrets) as secrets, array(select code from currencies where archived_at is null) as currencies,
    array(select id::text from rate_sets where archived_at is null) as sets`;
  // Значения нужны только проверке подписи: расшифровываем тот секрет, о котором спросили.
  const keys = await db<{ name: string; value: Buffer }[]>`select name, value from secrets where name in (select p.draft -> 'start' -> 'sign' ->> 'secret' from processes p where p.id = ${processId ?? null})`;
  const [own] = processId ? await db<{ def: ProcessDef | null; draft: ProcessDef }[]>`select v.def, p.draft from processes p left join process_versions v on v.process_id = p.id and v.version = p.published where p.id = ${processId}` : [];
  // Шаг держится за свою версию калькулятора, даже если тот уже изменён или убран в архив.
  const pinned = own ? allSteps(own.draft.steps).flatMap((s) => (s.kind === 'calculator' && s.calculatorId && s.version ? [`${s.calculatorId}:${s.version}`] : [])) : [];
  const calculators = await db<{ id: string; version: number; def: CalculatorDef; current: boolean }[]>`select c.id, v.version, v.def, c.archived_at is null and v.version = c.version as current
    from calculators c join calculator_versions v on v.calculator_id = c.id where (c.archived_at is null and v.version = c.version) or c.id || ':' || v.version = any(${pinned})`;
  const has = (list: string[]) => (x: string) => list.includes(x);
  const process = (id: string) => processes.find((p) => p.id === id);
  const byBase = new Map(bases.map((b) => [b.id, fields.filter((f) => f.base_id === b.id).map(toField)]));
  const services = await listServices(db);
  const boxes = await sendersFor(db, access);
  const channels = await channelsNow(db);
  const ai = await aiState(db);
  const papers = await paperInfos(db, access);
  const stored = own ? requestFields(own.draft).filter((f) => f.see?.later?.do === 'erase').map((f) => f.id) : [];
  const sight = { ...(await sightWorld(db, processId, stored)), ...(await shutToAuthor(db, access.userId)) };

  // Куда ведёт ответ ИИ через другие процессы. Процессы запускают друг друга и по кругу, поэтому начатый разбор не повторяется.
  const once = <T>(empty: T, find: (p: ProcessDef) => T) => {
    const known = new Map<string, T>();
    return (id: string): T => {
      if (!known.has(id)) {
        known.set(id, empty);
        const p = process(id);
        if (p) known.set(id, find(p.def));
      }
      return known.get(id)!;
    };
  };
  const care = {
    aiMoney: await choiceOf(db, 'aiMoney'),
    baseKey: (id: string) => bases.find((b) => b.id === id)?.key,
    acts: once(false, (def): boolean => {
      const open = unconfirmed(def, true, bringsAnswer(care));
      return allSteps(def.steps).some((s) => open.has(s.id) && moves(s, care) !== null);
    }),
    wakes: (baseId: string): string | null => processes.find((p) => (p.def.start.kind === 'row' || p.def.start.kind === 'date') && p.def.start.baseId === baseId && care.acts(p.id))?.name ?? null,
    answers: once(false, (def): boolean => unconfirmed(def, false, bringsAnswer(care)).has('finish')),
    unseen: once<string[]>([], (def): string[] => unseenFields(def, care)),
  };
  return {
    ...care,
    service: (id) => services.find((s) => s.id === id),
    mailbox: (id) => boxes.find((b) => b.id === id),
    paper: (id) => papers.get(id),
    mailReady: config.sandbox || boxes.length > 0,
    talkReady: config.sandbox || (await firstChannels(db, { robot: true, plain: true })).length > 0,
    channel: (id) => channels.find((c) => c.id === id),
    aiOn: ai.enabled,
    aiReady: ai.ready,
    mayGive: await loadPermits(db, processId),
    roles: true, processId, access, live: own?.def ?? null, sight,
    calculator: (id, version) => calculators.find((c) => c.id === id && (version ? c.version === version : c.current))?.def,
    base: (id) => byBase.get(id),
    baseName: (id) => bases.find((b) => b.id === id)?.name ?? tr('удалённая база'),
    titleField: (id) => bases.find((b) => b.id === id)?.title_field,
    role: has(ids.roles), user: has(ids.users), team: has(ids.teams), category: has(ids.categories), secret: has(ids.secrets),
    // В пробной копии вместо секретов стоят заглушки.
    badSecret: (name, way) => { if (config.sandbox) return null; const k = keys.find((x) => x.name === name); const wrong = k && readable(k.value) ? badKey(way, openSecret(k.value)) : null; return wrong && told(wrong); },
    currency: has(ids.currencies), rateSet: has(ids.sets),
    account: (id) => accounts.some((a) => a.id === id),
    accountCurrency: (id) => accounts.find((a) => a.id === id)?.currency,
    process: (id) => !!process(id),
    draftName: (id) => drafts.find((p) => p.id === id)?.name,
    processName: (id) => process(id)?.name ?? tr('удалённый процесс'),
    form: (id) => process(id)?.def.form,
    outputs: (id) => (process(id) ? requestFields(process(id)!.def) : undefined),
    mayStart: (id) => {
      const p = process(id);
      const g = processGrant(access, id, p?.kind_id ?? null);
      return g.start || g.edit || p?.created_by === access.userId;
    },
    action: getAction,
    actionCap: (id) => getAction(id)?.cap,
    our,
  };
}
