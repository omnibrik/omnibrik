// Сетка блоков: одна и та же в готовом разделе и в конструкторе.
import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import type { Block } from '@crm/shared/section';
import { useDirectory } from '../../app/session';
import { blockType } from './blocks';

/** Содержимое блока вместе с заголовком. */
export function BlockBody({ block: b, section, draft }: { block: Block; section: string; draft?: boolean }) {
  const d = useDirectory();
  const t = blockType(b.kind);
  if (!t) return null;
  const missing = t.missing?.(b) ?? null;
  const title = b.title || t.title(b, d);
  const link = draft ? null : t.link?.(b);
  return (
    <>
      {title && <h2>{link ? <Link href={link}>{title} <ArrowUpRight size={15} aria-hidden="true" /></Link> : title}</h2>}
      {missing ? <p className="hint sb-none">{missing}</p> : <t.View block={b} section={section} draft={draft} />}
    </>
  );
}
export const Grid = ({ children }: { children: ReactNode }) => <div className="sb-grid">{children}</div>;
