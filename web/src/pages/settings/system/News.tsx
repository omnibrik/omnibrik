import { tr } from '@crm/shared/i18n';
import { NEWS_PARTS, type News, type ReleaseView } from '@crm/shared/upgrade/system';
import { day } from './words';

/** Команды и имена файлов стоят в списке изменений в обратных кавычках, как принято на GitHub. */
export const Line = ({ children: text }: { children: string }) => <>{text.split(/`([^`]+)`/).map((x, i) => (i % 2 ? <code key={i}>{x}</code> : x))}</>;
export const NewsView = ({ n, head }: { n: News; head?: boolean }) => (
  <div className="sys-news">
    {head && <h3>{tr('Версия {version}', { version: n.version })} <small>{day(n.date)}</small></h3>}
    {n.about && <p><Line>{n.about}</Line></p>}
    {n.parts.map((p) => <div key={p.kind} data-kind={p.kind}><h4>{NEWS_PARTS[p.kind]}</h4><ul>{p.items.map((x) => <li key={x}><Line>{x}</Line></li>)}</ul></div>)}
  </div>
);
/** Что нового в выпуске, а под ним пропущенные версии. */
export function ReleaseNews({ r }: { r: ReleaseView }) {
  const [first, ...rest] = r.news;
  return (
    <>
      <NewsView n={first ?? { version: r.version, date: r.date, about: '', parts: [] }} />
      {rest.length > 0 && <details className="sys-between"><summary>{tr('Ещё {n} {n|версия|версии|версий} между вашей и этой', { n: rest.length })}</summary>{rest.map((n) => <NewsView key={n.version} n={n} head />)}</details>}
    </>
  );
}
