// Всё, что нужно экрану, чтобы понимать процесс: справочники, значения заявки, проверка.
import { useCallback, useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { ProcessItem } from '@crm/shared/builder';
import type { CalculatorItem } from '@crm/shared/calculator';
import type { FieldDef } from '@crm/shared/fields';
import type { ExprEnv } from '@crm/shared/expr';
import { tr } from '@crm/shared/i18n';
import { findRate, type RateBook } from '@crm/shared/money';
import type { ActionInfo, ProcessDef, Ref } from '@crm/shared/process';
import type { PublishWorld } from '@crm/shared/publish';
import type { SightWorld } from '@crm/shared/sight-check';
import type { AiState } from '@crm/shared/ai';
import { buildsCalculators, can, isAdmin } from '@crm/shared/rights';
import type { PaperItem } from '@crm/shared/papers';
import type { ServiceInfo } from '@crm/shared/service';
import type { ChannelView } from '@crm/shared/talk';
import { allSteps, requestFields } from '@crm/shared/tree';
import { processValues, stepNumbers, type ValueInfo } from '@crm/shared/values';
import { api, useGet } from '../../../app/api';
import { useDirectory, useMe, type DirectoryView } from '../../../app/session';
import { KIND_NAME } from './catalog';

export interface Lookups {
  d: DirectoryView;
  items: ProcessItem[];
  actions: ActionInfo[];
  /** Калькуляторы, которые открыты этому сотруднику. */
  calculators: CalculatorItem[];
  /** Подключённые сервисы с разрешёнными инструментами. */
  services: ServiceInfo[];
  world: PublishWorld;
}
export interface Ctx extends Lookups {
  def: ProcessDef;
  values: ValueInfo[];
  /** Номера одинаковых шагов, у которых берут значения: по ним их различают на схеме и в списке. */
  numbers: Map<string, number>;
  field: (ref: Ref) => FieldDef | undefined;
}

const NONE: never[] = [];

/** Прошлые версии калькуляторов, на которых держатся шаги: опубликованный процесс считает по своей. */
function usePinned(def: ProcessDef | undefined, list: CalculatorItem[]): CalculatorItem[] {
  const pins = new Set(def && allSteps(def.steps).flatMap((s) => {
    const now = s.kind === 'calculator' && s.version ? list.find((c) => c.id === s.calculatorId) : undefined;
    return now && s.kind === 'calculator' && now.version !== s.version ? [`/calculators/${now.id}?version=${s.version}`] : [];
  }));
  return useQueries({
    queries: [...pins].map((url) => ({ queryKey: [url], queryFn: () => api.get<CalculatorItem>(url), staleTime: Infinity })),
    combine: useCallback((all: { data?: CalculatorItem }[]) => all.flatMap((q) => q.data ?? []), []),
  });
}

/** fresh: процесс ни разу не публиковали, значит любой код в нём новый. */
export function useLookups(processId?: string, def?: ProcessDef, fresh = false): Lookups {
  const d = useDirectory();
  const me = useMe();
  const items = useGet<ProcessItem[]>('/processes').data ?? NONE;
  const actions = useGet<ActionInfo[]>('/actions').data ?? NONE;
  const loaded = useGet<CalculatorItem[]>('/calculators').data;
  const calculators = loaded ?? NONE;
  const pinned = usePinned(def, calculators);
  // Кто процессы не меняет, тому сервер этих списков не даёт.
  const builds = can(me.access, 'processes') || can(me.access, 'settings') || items.some((p) => p.grant.edit);
  const services = useGet<ServiceInfo[]>(builds ? '/connections/tools' : null).data;
  const papers = useGet<PaperItem[]>(builds ? '/papers' : null).data;
  const channels = useGet<ChannelView[]>(builds ? '/inbox/channels' : null).data;
  // Сколько людей увидят поле и где ещё берут его значение: это знает только сервер, и отвечает он тому, кто меняет процесс.
  const erased = def ? requestFields(def).filter((f) => f.see?.later?.do === 'erase').map((f) => f.id).join(',') : '';
  const own = items.some((p) => p.id === processId && p.grant.edit);
  const sight = useGet<SightWorld>(own ? `/processes/${processId}/sight?fields=${erased}` : null, { staleTime: 60_000 }).data;
  const ai = useGet<AiState>(builds ? `/ai/state${processId ? `?processId=${processId}` : ''}` : null).data;
  return useMemo(() => {
    const item = (id: string) => items.find((p) => p.id === id);
    const world: PublishWorld = {
      processId, access: me.access, roles: true,
      base: (id) => d.base(id)?.fields,
      // Всё видит только администратор. Остальным база или процесс могут быть просто не открыты.
      baseName: (id) => d.base(id)?.name ?? (isAdmin(me.access) ? tr('удалённая база') : tr('недоступная вам база')),
      titleField: (id) => d.base(id)?.titleField,
      role: (id) => !!d.role(id), user: (id) => !!d.user(id)?.active, team: (id) => !!d.team(id), category: (id) => !!d.category(id), account: (id) => !!d.account(id),
      accountCurrency: (id) => d.account(id)?.currency,
      secret: (name) => d.secrets.includes(name),
      currency: (code) => d.currencies.some((c) => c.code === code), rateSet: (id) => d.rateSets.some((s) => s.id === id),
      action: (id) => actions.find((a) => a.id === id),
      // Право на действие проверит сервер при публикации.
      actionCap: () => undefined,
      process: (id) => !!d.process(id)?.published,
      draftName: (id) => (d.process(id) && !d.process(id)!.published ? d.process(id)!.name : undefined),
      processName: (id) => d.process(id)?.name ?? (isAdmin(me.access) ? tr('удалённый процесс') : tr('недоступный вам процесс')),
      form: (id) => (d.process(id)?.published ? d.process(id)!.form : undefined),
      mayStart: (id) => {
        const g = item(id)?.grant ?? d.process(id)?.grant;
        return !!g && (g.start || g.edit);
      },
      ...(fresh ? { live: null } : {}), ...(sight ? { sight } : {}), ...(sight?.sends ? { mailReady: sight.sends.mail, talkReady: sight.sends.talk } : {}),
      baseKey: (id) => d.base(id)?.key,
      ...(services ? { service: (id: string) => services.find((s) => s.id === id) } : {}),
      ...(papers ? { paper: (id: string) => papers.find((p) => p.id === id) } : {}),
      ...(channels ? { channel: (id: string) => channels.find((c) => c.id === id) } : {}),
      ...(ai ? { aiOn: ai.enabled, aiReady: ai.ready, aiMoney: ai.money, mayGive: (target: string, ref: Ref) => ai.permits.some((p) => p.target === target && p.ref === ref) } : {}),
      // null: калькулятор сейчас знает только сервер, он и проверит.
      calculator: (id, version) => {
        const c = calculators.find((x) => x.id === id);
        if (!c) return loaded && buildsCalculators(me.access) && !version ? undefined : null;
        return !version || version === c.version ? c.def : (pinned.find((x) => x.id === id && x.version === version)?.def ?? null);
      },
    };
    return { d, items, actions, calculators, services: services ?? NONE, world: { ...world, our: d.companyFields } };
  }, [d, items, actions, calculators, services, papers, channels, ai, sight, loaded, pinned, me.access, processId, fresh]);
}

const stepName = (l: Lookups): NonNullable<Parameters<typeof processValues>[1]['stepName']> => (s) => {
  if (s.title) return s.title;
  if (s.kind === 'record') return tr('Строка «{base}»', { base: l.world.baseName(s.baseId ?? '') });
  if (s.kind === 'issue') return tr('Выдача «{base}»', { base: l.world.baseName(s.baseId ?? '') });
  if (s.kind === 'subprocess') return l.world.processName(s.processId ?? '');
  if (s.kind === 'action') return l.world.action(s.action)?.name ?? tr('Действие');
  if (s.kind === 'calculator') return l.calculators.find((c) => c.id === s.calculatorId)?.name ?? KIND_NAME.calculator;
  if ((s.kind === 'task' || s.kind === 'approval') && s.action.trim()) return actionName(s.action);
  return KIND_NAME[s.kind];
};
/** «проверяет {{data.sum}}» → «Проверяет …»: по этим словам шаг узнают в списке значений. */
function actionName(action: string): string {
  const text = action.trim().replace(/\{\{[^{}]*\}\}/g, '…');
  return (text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text).replace(/^./u, (c) => c.toLocaleUpperCase());
}

export function makeCtx(l: Lookups, def: ProcessDef): Ctx {
  const values = processValues(def, { ...l.world, stepName: stepName(l), outputs: (id) => l.items.find((p) => p.id === id)?.outputs });
  const map = new Map(values.map((v) => [v.ref, v.field]));
  const giving = new Set(values.flatMap((v) => (v.group === 'step' && v.stepId ? [v.stepId] : [])));
  const numbers = new Map([...stepNumbers(def, stepName(l))].filter(([id]) => giving.has(id)));
  return { ...l, def, values, numbers, field: (ref) => map.get(ref) };
}

/** Окружение формул с настоящими курсами. */
export function useRates(): ExprEnv {
  const { data } = useGet<RateBook>('/rates');
  const { timezone } = useDirectory();
  return useMemo(() => ({ rate: (from, to, set) => (from === to ? 1 : data ? findRate(data, from, to, set) : null), timezone }), [data, timezone]);
}
