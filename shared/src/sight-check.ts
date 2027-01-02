// Что стоит проверить в видимости полей перед публикацией. Почти всё здесь предупреждения: решает автор процесса.
import { isCovered, type FieldDef } from './fields.ts';
import { tr } from './i18n.ts';
import type { PayWorld } from './motivation.ts';
import type { Show as PortalShow } from './portal.ts';
import type { FormField, ProcessDef, Step } from './process.ts';
import type { PublishWorld } from './publish.ts';
import { can } from './rights.ts';
import { cellShow, clientShow, delicate, hushed, opensMore, ruled, seeOf, showFor, showOutside, usualNewFields, viewOf, type NewFields, type Viewer } from './sight.ts';
import { allSteps, fieldsOfStep, formOf, requestFields } from './tree.ts';
import type { Issue } from './validate.ts';

export interface SightWorld {
  rules: NewFields;
  /** Работающие сотрудники, кроме администраторов: администратор откроет закрытое и так. */
  people: { id: string; roleIds: string[] }[];
  /** Роли, кроме администратора: открыты ли им личные данные, какие базы они читают и что в них от них скрыто. */
  roles?: { id: string; personal: boolean; bases: Record<string, string[]> }[];
  /** { поле: где его ещё берут }, например «отчёт „Выплаты“». */
  uses: Record<string, string[]>;
  /** Что о полях решено в кабинете клиента. null: этого процесса в кабинете нет. */
  client: Record<string, PortalShow> | null;
  /** Чем процесс может написать первым: письмом и сообщением клиенту. Это нужно шагам, а не полям, но знает об этом тоже только сервер. */
  sends?: { mail: boolean; talk: boolean };
  /** Номера, закрытые от того, кто публикует: по их сообщениям процесс заявок не начнёт. Таких нет: пусто. */
  shut?: { channel: string; name: string }[];
  /** Правила комиссий: вместе с ними процесс может заплатить людям дважды. Нет ни одного включённого: пусто. */
  pay?: PayWorld;
}

/** Кого из сотрудников можно назвать заранее. null: это станет известно только в заявке. */
function peopleOf(def: ProcessDef, who: Viewer, people: SightWorld['people']): string[] | null {
  const role = (id: string) => people.filter((p) => p.roleIds.includes(id)).map((p) => p.id);
  if (who.startsWith('role:')) return role(who.slice(5));
  const doer = (s: Step | undefined): string[] | null => (!s || !('who' in s) || !s.who ? null : s.who.kind === 'role' ? role(s.who.roleId) : s.who.kind === 'user' ? [s.who.userId] : null);
  if (who.startsWith('step:')) return doer(allSteps(def.steps).find((s) => s.id === who.slice(5)));
  if (who === 'doers') return allSteps(def.steps).flatMap((s) => doer(s) ?? []);
  return null;
}
/** Сколько сотрудников увидят поле целиком. all: каждый, кому открыта заявка. */
export function crowdOf(def: ProcessDef, f: FieldDef, people: SightWorld['people']): { all: boolean; n: number } {
  const see = seeOf(f);
  if (!see) return { all: !isCovered(f), n: 0 };
  if (see.rest === 'full') return { all: true, n: 0 };
  // Человек подходит под несколько строк сразу, и действует самая широкая.
  const touches = new Map<string, Set<Viewer>>();
  for (const { who } of see.who) for (const id of peopleOf(def, who, people) ?? []) touches.set(id, (touches.get(id) ?? new Set()).add(who));
  return { all: false, n: [...touches.values()].filter((x) => showFor(see, x) === 'full').length };
}
/** Подозрительное: пароль или реквизит, который увидит слишком много людей. null: всё в порядке. */
export function doubtOf(def: ProcessDef, f: FieldDef, world: SightWorld | undefined): string | null {
  const rules = world?.rules ?? usualNewFields();
  const kind = delicate(f, rules);
  if ((kind !== 'secret' && kind !== 'requisite') || rules.kinds[kind].show === 'full') return null;
  const { all, n } = crowdOf(def, f, world?.people ?? []);
  if (all) return tr('«{name}» целиком увидит каждый, кому открыта заявка', { name: f.name });
  if (clientShow(f) === 'full' && showOutside(seeOf(f), 'client')) return tr('«{name}» целиком увидит клиент', { name: f.name });
  return n > rules.crowd ? tr('«{name}» целиком {n|увидит|увидят|увидят} {n} {n|человек|человека|человек}', { name: f.name, n }) : null;
}

const uses = (part: unknown, id: string): boolean => new RegExp(`\\bdata\\.${id.replace(/[^\w-]/g, '')}(?![\\w-])`).test(JSON.stringify(part ?? null));

export function sightIssues(def: ProcessDef, world: PublishWorld): Issue[] {
  const out: Issue[] = [];
  const warn = (stepId: string, text: string) => void out.push({ stepId, warn: true, text });
  const steps = allSteps(def.steps);
  const { fields, any } = ruled(def);
  const home = new Map<string, string>(def.form.map((f) => [f.id, 'start']));
  for (const s of steps) for (const f of fieldsOfStep(s)) if (!home.has(f.id)) home.set(f.id, s.id);
  const at = (f: FieldDef) => home.get(f.id) ?? 'start';

  if (world.live !== undefined && !can(world.access, 'personal')) out.push(...strangerIssues(def, world.live, at));
  for (const f of fields) {
    const doubt = doubtOf(def, f, world.sight);
    if (doubt) warn(at(f), doubt);
    if (doubt && delicate(f, world.sight?.rules) === 'secret' && f.type !== 'secret') warn(at(f), tr('«{name}» лежит в базе обычным текстом. Для паролей и кодов есть тип поля «Секрет»: он хранится зашифрованным', { name: f.name }));
  }
  const { start } = def;
  if (start.kind === 'client') for (const x of world.sight?.shut ?? []) if (!start.channels.length || start.channels.includes(x.channel)) warn('start', tr('По сообщениям из «{name}» заявки начинаться не будут: это подключение вам не открыто. Пусть процесс опубликует администратор или тот, кому оно открыто', { name: x.name }));
  if (!any) return out;

  const near = (id: string) => fields.find((f) => f.id === id);
  for (const f of fields.filter((x) => seeOf(x))) {
    const see = seeOf(f)!;
    if (see.later?.do === 'erase') {
      const taken = world.sight?.uses[f.id];
      warn(at(f), tr('«{name}» стирается насовсем через {n} {n|день|дня|дней} после закрытия заявки. Вернуть значение будет нельзя', { name: f.name, n: see.later.days }));
      if (taken?.length) warn(at(f), tr('«{name}» нужно ещё в других местах: {list}. После стирания там будет пусто', { name: f.name, list: taken.join(', ') }));
      for (const [id, from] of ruled(def).taken) if (from.includes(f.id)) warn(at(f), tr('«{name}» сотрётся, а посчитанное из него «{other}» останется', { name: f.name, other: near(id)?.name ?? '' }));
    }
    for (const { who } of see.who) {
      if ((who.startsWith('role:') && !world.role(who.slice(5))) || (who.startsWith('step:') && !steps.some((s) => s.id === who.slice(5)))) warn(at(f), tr('«{name}»: в правиле названы роль или шаг, которых больше нет', { name: f.name }));
    }
    if (hushed(f) && uses(def.title, f.id)) warn('start', tr('«{name}» в названии заявки выйдет точками: название читают все, кому открыта заявка', { name: f.name }));
    for (const s of steps) {
      if (hushed(f) && 'title' in s && (s.kind === 'task' || s.kind === 'approval' || s.kind === 'calculator') && uses(s.title, f.id)) warn(s.id, tr('«{name}» в названии задачи выйдет точками: его читают все, кому открыта заявка', { name: f.name }));
      if (formOf(s).some((x) => x.id === f.id) && cellShow(f, `step:${s.id}`, def, { personal: seesPersonal(s, world) }) === 'filled') warn(s.id, tr('«{name}»: исполнитель заполнит это поле, но прочитать записанное не сможет', { name: f.name }));
      const send = showOutside(see, 'service');
      if (send && send !== 'full' && ((s.kind === 'http' && uses([s.url, s.body, s.headers], f.id)) || (s.kind === 'tool' && uses(s.inputs, f.id)) || (s.kind === 'ai' && uses([s.give, s.task], f.id)))) warn(s.id, send === 'none' ? tr('«{name}» этому шагу не достанется: другим сервисам и ИИ оно закрыто', { name: f.name }) : tr('«{name}» уйдёт из этого шага точками: другим сервисам и ИИ оно закрыто', { name: f.name }));
      out.push(...copies(s, f, world));
    }
  }
  for (const s of steps) if (viewOf(s)?.some((r) => r.startsWith('data.') && !near(r.split('.')[1]))) warn(s.id, tr('Среди выбранного для исполнителя есть поле, которого больше нет'));
  return out;
}

/** Открыты ли исполнителю шага личные данные. Роль станет известна только в заявке: считаем, что открыты. */
const seesPersonal = (s: Step, world: PublishWorld): boolean => {
  const who = 'who' in s ? s.who : null;
  return who?.kind === 'ref' || (who?.kind === 'role' && !!world.sight?.roles?.find((r) => r.id === who.roleId)?.personal);
};
/** Закрытое поле копируется туда, где у него уже другие правила. */
function copies(s: Step, f: FieldDef, world: PublishWorld): Issue[] {
  if (!hushed(f)) return [];
  const open = (x: FieldDef | undefined) => !!x && !isCovered(x) && !hushed(x) && !x.personal;
  if (s.kind === 'subprocess' && s.processId) {
    const to = (world.form(s.processId) ?? []).find((x) => open(x) && s.inputs.some((i) => i.fieldId === x.id && uses(i.value, f.id)));
    return to ? [{ stepId: s.id, warn: true, text: tr('«{name}» уходит в процесс «{process}», а там поле «{other}» открыто всем', { name: f.name, process: world.processName(s.processId), other: to.name }) }] : [];
  }
  if (s.kind === 'record' && s.op !== 'find' && s.baseId) {
    // Роль, которой поле закрыто здесь, не видит его и в базе: рассказывать не о чем.
    const told = (id: string) => !world.sight?.roles || world.sight.roles.some((r) => r.bases[s.baseId!] && !r.bases[s.baseId!].includes(id) && showFor(seeOf(f)!, new Set<Viewer>([`role:${r.id}`])) !== 'full');
    const to = (world.base(s.baseId) ?? []).find((x) => open(x) && s.set.some((i) => i.fieldId === x.id && uses(i.value, f.id)) && told(x.id));
    return to ? [{ stepId: s.id, warn: true, text: tr('«{name}» останется в базе «{base}» в поле «{other}», и там его увидит каждый, кому открыта строка', { name: f.name, base: world.baseName(s.baseId), other: to.name }) }] : [];
  }
  return [];
}

/** Личное открывает только тот, кому оно открыто самому. */
function strangerIssues(def: ProcessDef, live: ProcessDef | null, at: (f: FieldDef) => string): Issue[] {
  const old = new Map((live ? requestFields(live) : []).map((f) => [f.id, f]));
  return requestFields(def).flatMap((f: FormField): Issue[] => {
    const was = old.get(f.id);
    if (was?.personal && !f.personal) return [{ stepId: at(f), text: tr('Отметку «Личные данные» с поля «{name}» может снять тот, кому личные данные открыты', { name: f.name }) }];
    if (!f.personal || !f.see || !opensMore(f.see, was?.see ?? { who: [], rest: 'none' })) return [];
    return [{ stepId: at(f), text: tr('«{name}»: личное поле может открыть другим тот, кому личные данные открыты самому', { name: f.name }) }];
  });
}
