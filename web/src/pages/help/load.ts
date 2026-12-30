// Страницы на языке читающего. Отдельно от pages.ts: проверкам нужен поиск, а не сборщик.
import { lang } from '@crm/shared/i18n';
import { topicsOf, type Help } from './pages';

export async function loadHelp(): Promise<Help> {
  const files = (await (lang() === 'ru' ? import('./ru') : import('./en'))).default;
  return topicsOf(new Map(Object.entries(files).map(([path, raw]) => [path.replace(/^.*\/docs\/\w+\//, '').replace(/\.md$/, ''), raw])));
}
