// Внедрить: чем копия отличается от рабочей системы, что из этого перенести и что тем временем поменяли без вас.
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { locale, mark, tr } from '@crm/shared/i18n';
import type { CopyChange, CopyCompare, Take } from '@crm/shared/sandbox';
import { refresh, useGet } from '../../../app/api';
import { Empty, Loading, Radios, Toggle } from '../../../ui/kit';
import { PlanView } from '../config/PlanView';

const KIND: Record<CopyChange['kind'], string> = { add: mark('Новое'), change: mark('Изменено'), remove: mark('Удалено') };
const whose = (x: { by: string | null; at: string | null }): string => [x.by, x.at && new Date(x.at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(', ');
const Lines = ({ list }: { list: string[] }) => list.length > 0 && <ul className="cfg-lines copy-lines">{list.map((l, i) => <li key={i}>{l}</li>)}</ul>;

/** Выбранное вместе с тем, без чего оно не заработает. */
function withNeeds(changes: CopyChange[], picked: Record<string, Take>): Record<string, Take> {
  const out = { ...picked };
  const queue = Object.keys(picked);
  for (let path = queue.pop(); path; path = queue.pop()) for (const need of changes.find((c) => c.path === path)?.needs ?? []) if (!out[need]) {
    out[need] = 'all';
    queue.push(need);
  }
  return out;
}

function Row({ c, how, forced, publish, onPick, onPublish }: { c: CopyChange; how: Take | undefined; forced: string | null; publish: boolean; onPick: (how: Take | null) => void; onPublish: (on: boolean) => void }) {
  const head = <><b>{c.title}</b> <span className="copy-kind" data-kind={c.kind}>{tr(KIND[c.kind])}</span></>;
  return (
    <li className="copy-change" data-on={how ? true : undefined}>
      {c.clash ? <div className="copy-change-head">{head}</div> : (
        <label className="copy-change-head"><input type="checkbox" checked={!!how} disabled={!!forced} onChange={(e) => onPick(e.target.checked ? 'all' : null)} /><span>{head}</span></label>
      )}
      <Lines list={c.lines} />
      {forced && <p className="hint">{tr('Нужно для «{name}», поэтому перенесётся вместе.', { name: forced })}</p>}
      {c.clash && (
        <div className="copy-clash">
          <p><TriangleAlert size={16} aria-hidden="true" /> <b>{tr('Это же место поменяли в рабочей системе')}</b>{whose(c.clash) && ` (${whose(c.clash)})`}</p>
          <Lines list={c.clash.lines} />
          <Radios label={tr('Что сделать: {name}', { name: c.title })} value={how ?? 'no'} onChange={(v) => onPick(v === 'no' ? null : v)} options={[
            { value: 'no', label: tr('Не переносить'), hint: tr('Останется как сейчас в рабочей системе') },
            ...(c.clash.partly ? [{ value: 'safe' as const, label: tr('Перенести только то, что там не трогали') }] : []),
            { value: 'all', label: tr('Взять из копии'), hint: tr('Чужая правка в этом месте пропадёт') },
          ]} />
        </div>
      )}
      {how && c.publish && <Toggle on={publish} onChange={onPublish}>{tr('Сразу опубликовать. Иначе процесс придёт черновиком')}</Toggle>}
    </li>
  );
}

export function Deploy() {
  const { data, error, isFetching } = useGet<CopyCompare>('/copy/changes', { staleTime: 0 });
  const [picked, setPicked] = useState<Record<string, Take>>({});
  const [publish, setPublish] = useState<string[]>([]);
  const [step, setStep] = useState<'pick' | 'plan' | 'done'>('pick');
  if (error) return <Empty title={tr('Сравнить не получилось')} text={error.message}><button type="button" className="btn" onClick={() => void refresh('/copy/changes')}>{tr('Попробовать ещё раз')}</button></Empty>;
  if (!data) return <Loading />;
  const { changes, live } = data;
  const known = Object.fromEntries(Object.entries(picked).filter(([path]) => changes.some((c) => c.path === path)));
  const take = withNeeds(changes, known);
  const n = Object.keys(take).length;
  if (step === 'done') {
    return (
      <Empty title={tr('Внедрено')} text={tr('Изменения уже работают. Если что-то не так, верните всё одной кнопкой в истории настройки.')}>
        <div className="row wrap copy-done"><Link href="/settings/config/history" className="btn">{tr('Открыть историю')}</Link><button type="button" className="btn primary" onClick={() => setStep('pick')}>{tr('Сравнить ещё раз')}</button></div>
      </Empty>
    );
  }
  if (step === 'plan') {
    return (
      <section className="cfg-card">
        <h2>{tr('Что изменится в рабочей системе')}</h2>
        <PlanView target={{ copy: { take, publish: publish.filter((path) => take[path]) } }} action={tr('Внедрить')} onCancel={() => setStep('pick')} onApplied={() => { setPicked({}); setPublish([]); setStep('done'); }} />
      </section>
    );
  }
  const plain = changes.filter((c) => !c.clash);
  const all = plain.length > 0 && plain.every((c) => take[c.path]);
  return (
    <div className="copy-deploy-page">
      {!changes.length ? <p className="copy-none">{tr('В копии ничего не поменяли: она такая же, как рабочая система.')}</p> : (
        <>
          <div className="row wrap copy-pick">
            <p className="hint">{tr('Отметьте, что перенести в рабочую систему. Остальное останется в копии.')}</p>
            {plain.length > 1 && <button type="button" className="btn" onClick={() => setPicked(all ? Object.fromEntries(Object.entries(known).filter(([path]) => !plain.some((c) => c.path === path))) : { ...known, ...Object.fromEntries(plain.map((c) => [c.path, 'all' as const])) })}>{all ? tr('Снять отметки') : plain.length < changes.length ? tr('Отметить всё, кроме спорного') : tr('Отметить всё')}</button>}
          </div>
          <ul className="panel copy-changes">
            {changes.map((c) => {
              const from = !known[c.path] && take[c.path] ? changes.find((x) => take[x.path] && x.needs.includes(c.path)) : undefined;
              return <Row key={c.path} c={c} how={take[c.path]} forced={from?.title ?? null} publish={publish.includes(c.path)} onPublish={(on) => setPublish(on ? [...publish, c.path] : publish.filter((p) => p !== c.path))}
                onPick={(how) => { const { [c.path]: _, ...rest } = known; setPicked(how ? { ...rest, [c.path]: how } : rest); }} />;
            })}
          </ul>
        </>
      )}
      {live.length > 0 && (
        <details className="copy-live">
          <summary><b>{tr('Что поменяли в рабочей системе после создания копии')}</b><span className="hint">{live.length}</span><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /></summary>
          <p className="hint">{tr('В копии этого нет. При внедрении эти правки останутся на месте.')}</p>
          <ul className="copy-changes">{live.map((c) => <li key={c.path} className="copy-change"><div className="copy-change-head"><b>{c.title}</b> <span className="copy-kind" data-kind={c.kind}>{tr(KIND[c.kind])}</span></div>{whose(c) && <small className="hint">{whose(c)}</small>}<Lines list={c.lines} /></li>)}</ul>
        </details>
      )}
      {changes.length > 0 && data.adminOnly && <p className="hint">{tr('Переносит изменения администратор: так решила компания. Отметьте нужное и покажите ему.')}</p>}
      {changes.length > 0 && <div className="row wrap"><button type="button" className="btn primary" disabled={!n || isFetching} onClick={() => setStep('plan')}>{n ? tr('Проверить {n} {n|изменение|изменения|изменений}', { n }) : tr('Ничего не отмечено')}</button></div>}
    </div>
  );
}
