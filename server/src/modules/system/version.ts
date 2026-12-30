// Какая версия работает. В установленной программе рядом лежит release.json, в рабочей папке разработчика версию называет CHANGELOG.md.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NEWS_FILES, parseNews } from '@crm/shared/upgrade/system';
import { root } from '../../config.ts';

interface Own {
  version: string;
  /** Программа поставлена из подписанного архива, а не запущена из рабочей папки. */
  released: boolean;
}
let own: Own | null = null;
export function ownVersion(): Own {
  if (own) return own;
  const at = resolve(root, 'release.json');
  if (existsSync(at)) return (own = { version: (JSON.parse(readFileSync(at, 'utf8')) as { version: string }).version, released: true });
  const log = resolve(root, NEWS_FILES.en);
  return (own = { version: (existsSync(log) && parseNews(readFileSync(log, 'utf8')).news[0]?.version) || '0.0.0', released: false });
}
