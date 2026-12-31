// Сравнение: что изменится, о чём предупреждаем, что мешает. Один и тот же вид у файла, шаблона, отката и мастера.
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, CircleAlert, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { ProcessItem } from '@crm/shared/builder';
import type { Change, ConfigDoc, PartInfo, Plan, Warning, WarningKind } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { ApiFail, api, queryClient, useGet, useSend } from '../../../app/api';
import { Empty, Loading, Toggle } from '../../../ui/kit';
import './config.css';

export interface Target {
  doc?: ConfigDoc;
  templateId?: string;
  undo?: number;
  label?: string;
  /** Выбранное из пробной копии. Что публиковать, здесь уже решено. */
  copy?: { take: Record<string, 'all' | 'safe'>; publish: string[] };
}
const WARNINGS: [WarningKind, string][] = [
  ['loss', mark('Пропадут значения')],
  ['rights', mark('Станет доступно больше')],
  ['code', mark('Код в процессах')],
  ['publish', mark('Сразу начнёт работать')],
  ['note', mark('Полезно знать')],
];
const SIGN: Record<Change['kind'], string> = { add: mark('Добавится'), change: mark('Изменится'), remove: mark('Исчезнет') };
const DONE: Record<Change['kind'], string> = { add: mark('Добавлено'), change: mark('Изменено'), remove: mark('Удалено') };

/** past: запись истории, а не план. */
export function ChangeList({ changes, past }: { changes: Change[]; past?: boolean }) {
  return (
    <ul className="cfg-changes">
      {changes.map((c) => (
        <li key={`${c.kind}:${c.path}`} data-kind={c.kind}>
          <div className="cfg-change-head"><span className="cfg-sign">{tr((past ? DONE : SIGN)[c.kind])}</span><b>{c.title}</b></div>
          {c.lines.length > 0 && <ul className="cfg-lines">{c.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        </li>
      ))}
    </ul>
  );
}

export function Warnings({ list }: { list: Warning[] }) {
  return (
    <div className="cfg-warnings">
      {WARNINGS.map(([kind, title]) => {
        const own = list.filter((w) => w.kind === kind);
        if (!own.length) return null;
        return (
          <details key={kind} className="cfg-warning" data-kind={kind} open={kind === 'loss' || kind === 'code' || own.length < 4}>
            <summary><TriangleAlert size={16} aria-hidden="true" /><b>{tr(title)}</b><span className="hint">{own.length}</span><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /></summary>
            <ul>{own.map((w) => <li key={w.text}>{w.text}</li>)}</ul>
          </details>
        );
      })}
    </div>
  );
}

const total = (changes: Change[]): string =>
  (['add', 'change', 'remove'] as const).map((k) => [k, changes.filter((c) => c.kind === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${tr(SIGN[k])}: ${n}`).join(' · ');

/** Разделы, которые затронет план, по порядку и с раскрытием: у большого шаблона десятки изменений. */
function ByPart({ changes }: { changes: Change[] }) {
  const parts = useGet<PartInfo[]>('/config/parts');
  const keys = [...new Set(changes.map((c) => c.part))];
  const open = changes.length <= 12;
  return (
    <div className="panel">
      {keys.map((key) => {
        const own = changes.filter((c) => c.part === key);
        return (
          <details key={key} className="cfg-part" open={open}>
            <summary><b>{parts.data?.find((p) => p.key === key)?.title ?? key}</b><span className="hint">{total(own)}</span><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /></summary>
            <ChangeList changes={own} />
          </details>
        );
      })}
    </div>
  );
}

export function PlanView({ target, action, onApplied, onCancel, nothing }: { target: Target; action: string; onApplied: (r: { historyId: number | null }) => void; onCancel?: () => void; nothing?: string }) {
  // Набор ставят в пустую систему: менять в ней нечего, поэтому процессы включаются сразу. Иначе у людей было бы пусто.
  const { data: own, isLoading: looking } = useGet<ProcessItem[]>(target.templateId ? '/processes' : null);
  const [picked, setPublish] = useState<boolean | null>(null);
  const publish = picked ?? (!!target.templateId && own?.length === 0);
  const [examples, setExamples] = useState(true);
  const brings = !!target.templateId || !!target.doc;
  const [at, body] = target.copy ? ['/copy', target.copy] : ['/config', { ...target, publish, ...(brings ? { examples } : {}) }];
  const plan = useQuery<Plan, ApiFail>({
    queryKey: ['/config/plan', JSON.stringify(body)], queryFn: () => api.post<Plan>(`${at}/plan`, body), enabled: !looking, staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false,
    placeholderData: (old) => old,
  });
  const apply = useSend(() => api.post<{ historyId: number | null }>(`${at}/apply`, { ...body, stamp: plan.data?.stamp }), {
    done: tr('Настройка применена'),
    onDone: async (r) => {
      onApplied(r);
      // Поменяться могло всё: роли, меню, валюты, справочники.
      await queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== '/config/plan' });
    },
  });
  if (plan.error) {
    return (
      <Empty title={tr('Сравнить не получилось')} text={plan.error.message}>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>{tr('Назад')}</button>}
      </Empty>
    );
  }
  if (!plan.data) return <Loading />;
  const { changes, warnings, problems } = plan.data;
  const busy = apply.isPending || plan.isFetching;
  // О публикации спрашиваем, только если в документе есть что публиковать.
  const asks = !target.copy && (publish || warnings.some((w) => w.path?.startsWith('processes.') && w.kind === 'note') || changes.some((c) => c.part === 'processes' && c.kind !== 'remove'));
  return (
    <div className="cfg-plan" aria-busy={busy}>
      {problems.length > 0 && (
        <div className="cfg-problems" role="alert">
          <b><CircleAlert size={17} aria-hidden="true" /> {tr('Применить нельзя, пока не исправлено')}</b>
          <ul>{problems.map((p, i) => <li key={i}>{p.text}</li>)}</ul>
        </div>
      )}
      <Warnings list={warnings} />
      {changes.length ? (
        <>
          <p className="cfg-total">{tr('Всего изменений: {n}', { n: changes.length })}{new Set(changes.map((c) => c.kind)).size > 1 && <span className="hint"> {total(changes)}</span>}</p>
          <ByPart changes={changes} />
        </>
      ) : (
        <p className="hint">{nothing ?? tr('Менять нечего: система уже такая.')}</p>
      )}
      {asks && <Toggle on={publish} onChange={setPublish}>{tr('Сразу включить процессы. Иначе они останутся черновиками, и вы опубликуете их сами')}</Toggle>}
      {!!plan.data.examples?.length && (
        <div className="cfg-examples">
          <Toggle on={examples} onChange={setExamples}>{tr('Добавить примеры, их можно поправить или удалить')}</Toggle>
          <ul className="cfg-lines">{plan.data.examples.map((x) => <li key={x.base}><b>{x.name}</b>: {x.rows.join(', ')}</li>)}</ul>
        </div>
      )}
      <div className="row wrap cfg-buttons">
        {changes.length > 0 && <button type="button" className="btn primary" disabled={busy || problems.length > 0} onClick={() => apply.mutate(undefined, { onError: (e) => e.status === 409 && void plan.refetch() })}>{apply.isPending ? tr('Применяем…') : action}</button>}
        {onCancel && <button type="button" className="btn" disabled={apply.isPending} onClick={onCancel}>{tr('Отмена')}</button>}
        {busy && <span className="spinner" role="status" aria-label={tr('Загружаем…')} />}
      </div>
      {changes.length > 0 && !problems.length && <small className="hint">{tr('Применяется целиком или никак. Изменение останется в истории, его можно вернуть.')}</small>}
    </div>
  );
}

