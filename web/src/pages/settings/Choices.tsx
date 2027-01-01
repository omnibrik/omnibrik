// «Правила»: вопросы, на которые каждая компания отвечает сама. Сами вопросы в shared/src/choices.ts, страница строится по ним.
import './settings.css';
import './choices.css';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { CHOICE_GROUPS, CHOICE_IDS, choiceDef, dangerOf, sameChoice, tellChoice, type ChoiceGroup, type ChoiceId, type ChoicesReply, type Hours } from '@crm/shared/choices';
import { inEvery, tr } from '@crm/shared/i18n';
import { phoneCountries } from '@crm/shared/phones';
import { plural, type Forms } from '@crm/shared/plural';
import { api, useGet, useSend } from '../../app/api';
import { searchWords } from '../../app/lang';
import { Empty, Loading, Picker, Radios, Segmented, Toggle } from '../../ui/kit';
import { NewFields } from './guard/NewFields';

export const useChoices = () => useGet<ChoicesReply>('/choices', { staleTime: 5 * 60_000 });
const isOwn = (r: ChoicesReply, id: ChoiceId) => !sameChoice(r.values[id], choiceDef(id).usual);
const small = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Число записывается, когда его дописали: иначе «50» сохранилось бы сначала как «5». */
function Amount({ value, min, max, label, onChange }: { value: number; min: number; max: number; label: string; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const put = () => {
    const n = Math.min(max, Math.max(min, Number(text) || min));
    setText(String(n));
    if (n !== value) onChange(n);
  };
  return <input className="input num" inputMode="numeric" aria-label={label} value={text} onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 7))} onBlur={put} onKeyDown={(e) => e.key === 'Enter' && put()} />;
}

function Answer({ id, value, onChange }: { id: ChoiceId; value: unknown; onChange: (v: unknown) => void }) {
  const d = choiceDef(id);
  const ask = tr(d.ask);
  if (d.kind === 'yes') return <Segmented label={ask} value={value ? 'yes' : 'no'} options={[{ value: 'no', label: tr('Нет') }, { value: 'yes', label: tr('Да') }]} onChange={(v) => onChange(v === 'yes')} />;
  if (d.kind === 'one') return <Radios label={ask} value={String(value)} options={Object.entries(d.options).map(([v, text]) => ({ value: v, label: tr(text) }))} onChange={onChange} />;
  if (d.kind === 'hours') {
    const h = value as Hours;
    return (
      <div className="choice-hours">
        <span>{tr('с')}</span><input type="time" className="input" aria-label={tr('Начало')} value={h.from} onChange={(e) => e.target.value && onChange({ ...h, from: e.target.value })} />
        <span>{tr('до')}</span><input type="time" className="input" aria-label={tr('Конец')} value={h.to} onChange={(e) => e.target.value && onChange({ ...h, to: e.target.value })} />
      </div>
    );
  }
  if (d.kind === 'country') return <div className="choice-country"><Picker label={ask} value={value ? [String(value)] : []} placeholder={tr('Не выбрана')} options={phoneCountries()} onChange={(v) => onChange(v[0] ?? null)} /></div>;
  const n = (value ?? d.usual ?? d.min) as number;
  const field = <span className="choice-number"><Amount value={n} min={d.min} max={d.max} label={ask} onChange={onChange} /> {plural(n, [...d.unit] as Forms)}</span>;
  if (!d.none) return field;
  return <Radios label={ask} value={value === null ? 'none' : 'some'} options={[{ value: 'some', label: tr('Указать число') }, { value: 'none', label: tr(d.none) }]} onChange={(v) => onChange(v === 'none' ? null : n)} extra={{ some: field }} />;
}

function Row({ id, value }: { id: ChoiceId; value: unknown }) {
  const d = choiceDef(id);
  const save = useSend((v: unknown) => api.put(`/choices/${id}`, { value: v }), { refresh: ['/choices'], done: tr('Сохранено') });
  // Пока сервер отвечает, на экране уже новый ответ. Отказ вернёт прежний.
  const now = save.isPending ? save.variables : value;
  const danger = dangerOf(id, now);
  return (
    <li id={id}>
      <h3>{tr(d.ask)}</h3>
      {d.about && <p className="hint">{tr(d.about)}</p>}
      <Answer id={id} value={now} onChange={(v) => save.mutate(v)} />
      {danger && <p className="choice-danger"><TriangleAlert size={16} aria-hidden="true" /> {danger}</p>}
      {!sameChoice(now, d.usual) && <p className="hint">{tr('Обычно: {usual}.', { usual: small(tellChoice(id, d.usual)) })} <button type="button" className="link" onClick={() => save.mutate(d.usual)}>{tr('Вернуть обычное')}</button></p>}
    </li>
  );
}

/** Правила одного раздела. Ставится и на странице самого раздела: там их ищут первым делом. flat: редкие не прятать. */
export function ChoiceGroupList({ group, only, title, flat }: { group: ChoiceGroup; only?: (id: ChoiceId) => boolean; title?: string; flat?: boolean }) {
  const head = useId();
  const { data } = useChoices();
  if (!data) return null;
  const ids = CHOICE_IDS.filter((id) => choiceDef(id).group === group && data.may.includes(id) && (!only || only(id)));
  if (!ids.length) return null;
  const often = ids.filter((id) => !choiceDef(id).rare);
  const top = flat || !often.length ? ids : often;
  const rare = ids.filter((id) => !top.includes(id));
  const own = rare.filter((id) => isOwn(data, id)).length;
  const list = (some: ChoiceId[]) => <ul className="panel choices">{some.map((id) => <Row key={id} id={id} value={data.values[id]} />)}</ul>;
  return (
    <section aria-labelledby={head} data-rules={group}>
      <h2 id={head}>{title ?? tr(CHOICE_GROUPS[group])}</h2>
      {list(top)}
      {rare.length > 0 && <details className="choice-rare"><summary>{own ? tr('Дополнительно: {n}, изменено {own}', { n: rare.length, own }) : tr('Дополнительно: {n}', { n: rare.length })}</summary>{list(rare)}</details>}
    </section>
  );
}

export function Choices() {
  const { data, error } = useChoices();
  const [text, setText] = useState('');
  const [own, setOwn] = useState(false);
  useEffect(searchWords, []);
  // Ссылка с другой страницы ведёт к одному вопросу. Прокрутка самой страницы успевает раньше.
  useEffect(() => {
    const at = data && location.hash ? document.getElementById(location.hash.slice(1)) : null;
    const timer = at && setTimeout(() => { at.scrollIntoView({ block: 'center' }); at.setAttribute('data-spot', ''); }, 120);
    return () => { if (timer) clearTimeout(timer); };
  }, [!data]);
  if (error) return <Empty title={tr('Правила не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  // Сервер могли обновить, а страница ещё прежняя: незнакомые ей правила она пропускает.
  const may = CHOICE_IDS.filter((id) => data.may.includes(id));
  const changed = may.filter((id) => isOwn(data, id));
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (id: ChoiceId) => {
    const d = choiceDef(id);
    const all = [d.ask, d.about, ...(d.kind === 'one' ? Object.values(d.options) : []), CHOICE_GROUPS[d.group]].flatMap((x) => inEvery(() => tr(x ?? ''))).join(' ').toLowerCase();
    return (!own || changed.includes(id)) && words.every((w) => all.includes(w));
  };
  const groups = (Object.keys(CHOICE_GROUPS) as ChoiceGroup[]).filter((g) => may.some((id) => choiceDef(id).group === g && fits(id)));
  return (
    <>
      <div className="choice-tools">
        <input type="search" className="input" placeholder={tr('Найти правило')} aria-label={tr('Найти правило')} value={text} onChange={(e) => setText(e.target.value)} />
        {changed.length > 0 && <Toggle on={own} onChange={setOwn}>{tr('Только те, что вы изменили: {n}', { n: changed.length })}</Toggle>}
      </div>
      {groups.length > 3 && (
        <nav className="choice-nav" aria-label={tr('Разделы правил')}>
          {groups.map((g) => <button key={g} type="button" className="btn small" onClick={() => document.querySelector(`[data-rules="${g}"]`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>{tr(CHOICE_GROUPS[g])}</button>)}
        </nav>
      )}
      {groups.length ? <div className="settings-parts">{groups.map((g) => <ChoiceGroupList key={g} group={g} only={fits} flat={own || words.length > 0} />)}{!own && !words.length && <NewFields />}</div> : <Empty title={tr('Таких правил нет')} text={tr('Попробуйте другое слово.')} />}
    </>
  );
}
