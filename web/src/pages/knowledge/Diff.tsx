// Разница двух текстов построчно. Одинаковое вокруг правки видно, остальное свёрнуто.
import { useMemo, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { diffLines, type DiffLine } from '@crm/shared/knowledge';

const AROUND = 2;
type Piece = { hidden: DiffLine[] } | { line: DiffLine };
function pieces(list: DiffLine[]): Piece[] {
  const near = list.map((_, i) => list.slice(Math.max(0, i - AROUND), i + AROUND + 1).some((x) => x.kind !== 'same'));
  const out: Piece[] = [];
  list.forEach((line, i) => {
    const last = out.at(-1);
    if (near[i]) out.push({ line });
    else if (last && 'hidden' in last) last.hidden.push(line);
    else out.push({ hidden: [line] });
  });
  return out.flatMap((p) => ('hidden' in p && p.hidden.length <= 2 ? p.hidden.map((line) => ({ line })) : [p]));
}
const Line = ({ l }: { l: DiffLine }) => <p data-kind={l.kind}><span aria-hidden="true">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span><span>{l.kind !== 'same' && <i className="kb-aloud">{l.kind === 'add' ? tr('Добавлено:') : tr('Убрано:')} </i>}{l.text || ' '}</span></p>;
function Hidden({ list }: { list: DiffLine[] }) {
  const [open, setOpen] = useState(false);
  return open ? <>{list.map((l, i) => <Line key={i} l={l} />)}</> : <button type="button" onClick={() => setOpen(true)}>{tr('Без изменений: {n} {n|строка|строки|строк}', { n: list.length })}</button>;
}
export function Diff({ before, after }: { before: { title: string; text: string }; after: { title: string; text: string } }) {
  const list = useMemo(() => diffLines(before.text, after.text), [before.text, after.text]);
  const renamed = before.title !== after.title;
  if (!renamed && list.every((l) => l.kind === 'same')) return <p className="hint">{tr('Текст одинаковый.')}</p>;
  return (
    <div className="kb-diff">
      {renamed && <p data-kind="title">{tr('Название было «{old}», стало «{next}»', { old: before.title, next: after.title })}</p>}
      {pieces(list).map((p, i) => ('line' in p ? <Line key={i} l={p.line} /> : <Hidden key={i} list={p.hidden} />))}
    </div>
  );
}
