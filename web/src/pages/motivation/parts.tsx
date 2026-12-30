import type { ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import { progressShare, type GradeInfo, type Progress, type RuleOptions } from '@crm/shared/motivation';
import { PageHead, Picker, Pill } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import { useTabs } from './data';

export function Head({ title, about, actions }: { title: ReactNode; about?: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <PageHead title={title} about={about} actions={actions} />
      <SubNav label={tr('Мотивация')} tabs={useTabs()} />
    </>
  );
}
export const Level = ({ grade }: { grade: Pick<GradeInfo, 'name' | 'color'> }) => <Pill color={grade.color}>{grade.name}</Pill>;

/** Полоса условия. Доля ошибок не наполняется, а либо в норме, либо нет. */
export function Bar({ item, text, label }: { item: Progress; text: string; label: string }) {
  const share = Math.round(progressShare(item) * 100);
  const over = !item.done && (item.metric === 'late' || item.metric === 'returned') && item.now !== null;
  return (
    <div className="mot-bar">
      <span><b>{label}</b><span className="num-text" data-done={item.done || undefined} data-over={over || undefined}>{text}</span></span>
      <span className="meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={share} aria-valuetext={text} data-done={item.done || undefined} data-over={over || undefined}><i style={{ width: `${over ? 100 : share}%` }} /></span>
    </div>
  );
}

/** Процессы и виды в одном списке: вид берёт и те процессы, которые появятся потом. */
export function OverPick({ options, value, onChange, label, placeholder }: { options: RuleOptions; value: { processes: string[]; kinds: string[] }; onChange: (v: { processes: string[]; kinds: string[] }) => void; label: string; placeholder: string }) {
  const list = [
    ...options.processes.map((p) => ({ value: `p:${p.id}`, label: p.name, hint: options.kinds.find((k) => k.id === p.kindId)?.name })),
    ...options.kinds.map((k) => ({ value: `k:${k.id}`, label: tr('Все процессы вида «{name}»', { name: k.name }), hint: tr('И те, что появятся потом') })),
  ];
  const ids = (list: string[], head: string) => list.filter((x) => x.startsWith(head)).map((x) => x.slice(2));
  return <Picker multiple label={label} placeholder={placeholder} options={list} value={[...value.processes.map((x) => `p:${x}`), ...value.kinds.map((x) => `k:${x}`)]} onChange={(v) => onChange({ processes: ids(v, 'p:'), kinds: ids(v, 'k:') })} />;
}
