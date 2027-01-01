// Каталог бизнесов: группы, поиск и карточка до установки. Один и тот же на экране «Шаблоны» и в мастере первого запуска.
import { ArrowLeft } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'wouter';
import { BUSINESS_GROUPS, foundBy, LATER, templateTexts, type BusinessGroup } from '@crm/shared/config/catalog';
import type { TemplateInfo } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { STARTED, type Started } from '@crm/shared/process';
import { Icon } from '../../../ui/kit';
import { Shelf, ShelfRow, type ShelfPlace } from '../../../ui/Shelf';

/** Эти разделы человек узнаёт сразу, поэтому они стоят первыми и с пояснениями. Остальное одной строкой. */
const MAIN = ['roles', 'bases', 'processes'];
const groups = () => (Object.keys(BUSINESS_GROUPS) as BusinessGroup[]).map((key) => ({ key, ...BUSINESS_GROUPS[key] }));

export function BusinessCatalog({ list, place, onPlace, onOpen }: { list: TemplateInfo[]; place: ShelfPlace; onPlace: (p: ShelfPlace) => void; onOpen: (id: string) => void }) {
  const ready = list.filter((t) => t.card && t.card.group !== 'blank');
  const blank = list.find((t) => t.card?.group === 'blank');
  const row = (t: TemplateInfo, query: string) => {
    const why = query && foundBy(query, `${t.name} ${t.about}`, t.card!.fits);
    return <ShelfRow icon={t.icon} name={t.name} about={t.about} note={why ? tr('Подходит: {what}', { what: why }) : undefined} onClick={() => onOpen(t.id)} />;
  };
  return (
    <Shelf groups={groups()} items={ready} groupOf={(t) => t.card!.group} place={place} onPlace={onPlace} row={row}
      weigh={templateTexts}
      label={tr('Найти своё дело')} hint={tr('Например, ремонт, магазин или склад')} none={tr('Такого дела пока нет. Попробуйте другое слово: что вы продаёте, чините или кого записываете. Или начните с пустой системы и добавьте готовые процессы по одному.')}
      foot={blank && <ul className="panel"><li><ShelfRow icon={blank.icon} name={BUSINESS_GROUPS.blank.name} about={BUSINESS_GROUPS.blank.about} onClick={() => onOpen(blank.id)} /></li></ul>} />
  );
}

const STARTERS: Started[] = ['hand', 'link', 'self'];
type Content = TemplateInfo['contents'][number];
const Names = ({ of: c, which }: { of: Content; which?: (i: number) => boolean }) => (
  <ul className="sc-list">{c.names.map((name, i) => (!which || which(i)) && <li key={name}><b>{name}</b>{c.abouts?.[i] && <small>{c.abouts[i]}</small>}</li>)}</ul>
);
/** Что появится в системе. */
function Inside({ template: t }: { template: TemplateInfo }) {
  const main = MAIN.flatMap((key) => t.contents.filter((c) => c.part === key && c.names.length));
  const rest = t.contents.filter((c) => !MAIN.includes(c.part) && c.names.length);
  return (
    <>
      <div className="sc-two">
        {main.map((c) => (
          <section key={c.part}>
            <h3>{c.title}</h3>
            {c.starts ? STARTERS.filter((s) => c.starts!.includes(s)).map((s) => (
              <Fragment key={s}>
                <h4>{STARTED[s]}</h4>
                {s === 'self' && <p className="hint">{tr('Нажимать ничего не нужно: придёт день или появится строка, и задача сама окажется у того, кто её делает.')}</p>}
                <Names of={c} which={(i) => c.starts![i] === s} />
              </Fragment>
            )) : <Names of={c} />}
          </section>
        ))}
      </div>
      {rest.length > 0 && <dl className="cfg-contents">{rest.map((c) => <div key={c.part}><dt>{c.title}</dt><dd>{c.names.join(', ')}</dd></div>)}</dl>}
    </>
  );
}

/** Карточка до установки. linked: можно ли уйти отсюда в настройки, в мастере человек ещё не закончил. children: кнопки. */
export function BusinessCard({ template: t, linked, onBack, children }: { template: TemplateInfo; linked?: boolean; onBack: () => void; children: ReactNode }) {
  const { card } = t;
  return (
    <article className="sc-in">
      <button type="button" className="link" onClick={onBack}><ArrowLeft size={15} /> {tr('Все шаблоны')}</button>
      <header className="sc-head"><Icon name={t.icon} size={22} /><div><h2>{t.name}</h2>{t.about && <p className="hint">{t.about}</p>}</div></header>
      {!!card?.fits.length && <section><h3>{tr('Кому подойдёт')}</h3><ul className="sc-tags">{card.fits.map((x) => <li key={x}>{x}</li>)}</ul></section>}
      <Inside template={t} />
      {t.partial && <p className="hint">{tr('В шаблоне есть и то, что вам не открыто. Эти части здесь не показаны и от вашего имени не ставятся.')}</p>}
      {card?.lacks && <p className="sc-note"><b>{tr('Чего здесь нет.')}</b> {card.lacks}</p>}
      {!!card?.later.length && (
        <section>
          <h3>{tr('Что подключить потом')}</h3>
          <ul className="sc-list">{card.later.map((k) => <li key={k}>{linked ? <Link href={LATER[k].to} className="link">{LATER[k].name}</Link> : LATER[k].name}</li>)}</ul>
        </section>
      )}
      {children}
    </article>
  );
}
