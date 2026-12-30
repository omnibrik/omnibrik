import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

export const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className="input-field"><span>{label}</span>{children}</div>;

/** Строка списка, которая раскрывается в настройки. */
export function Fold({ title, about, problem, warn, open, onOpen, acts, children }: { title: string; about?: string; problem?: string; warn?: string; open: boolean; onOpen: () => void; acts?: ReactNode; children: ReactNode }) {
  return (
    <li className="paper-card" data-open={open || undefined} data-bad={!!problem || undefined}>
      <button type="button" className="paper-card-head" aria-expanded={open} onClick={onOpen}>
        <span><b>{title}</b>{(problem ?? about) && <small>{problem ?? about}</small>}</span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="paper-card-body">
          {warn && <p className="paper-warn">{warn}</p>}
          {children}
          {acts && <div className="row paper-card-acts">{acts}</div>}
        </div>
      )}
    </li>
  );
}
