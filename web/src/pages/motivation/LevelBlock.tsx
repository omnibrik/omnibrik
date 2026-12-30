// Блок на карточке сотрудника: уровень, с какого дня и как он менялся.
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { LevelReply } from '@crm/shared/motivation';
import { useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { dayOf } from './data';
import '../finance/finance.css';
import './motivation.css';
import { Level } from './parts';
import { GradeDialog } from './People';

export function LevelBlock({ userId }: { userId: string }) {
  const d = useDirectory();
  const [open, setOpen] = useState(false);
  const { data } = useGet<LevelReply>(d.user(userId)?.agent ? null : `/motivation/users/${userId}/level`);
  // Уровней в компании нет, и показывать нечего.
  if (!data || (!data.lines.length && !data.history.length && !(data.manage && d.grades?.length))) return null;
  return (
    <section className="card-block">
      <h3>{tr('Уровень')}</h3>
      {data.lines.map((l) => <p key={l.id}><Level grade={l.grade} /> <span className="hint">{tr('{line}, с {day}', { line: l.name, day: dayOf(l.since) })}</span></p>)}
      {!data.lines.length && <p className="hint">{tr('Уровень не назначен')}</p>}
      {data.history.length > 1 && (
        <details className="more-fields"><summary>{tr('История уровней')}</summary>
          <ul className="mot-history">{data.history.map((h) => <li key={h.id}><span className="hint">{dayOf(h.since)}</span><span>{h.grade?.name ?? tr('Убран из линейки')}<small>{[h.by, h.reason].filter(Boolean).join(': ')}</small></span></li>)}</ul>
        </details>
      )}
      {data.manage && <button type="button" className="btn" onClick={() => setOpen(true)}>{data.lines.length ? tr('Изменить уровень') : tr('Назначить уровень')}</button>}
      {open && <GradeDialog userId={userId} name={d.user(userId)?.name ?? ''} now={data.lines} onClose={() => setOpen(false)} />}
    </section>
  );
}
