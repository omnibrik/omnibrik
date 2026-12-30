// Ссылка из чужого текста. Отдельно от Markdown.tsx: переписке и главной разбор разметки не нужен, а весит он больше самих страниц.
import type { ReactNode } from 'react';
import { safeLink } from '@crm/shared/talk';

export function SafeLink({ href, children }: { href: string; children: ReactNode }) {
  const url = safeLink(href);
  return url ? <a href={url} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <>{children}</>;
}
