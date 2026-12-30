import { ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { WISH_KINDS, WISH_STATES, type Wish, type WishState } from '@crm/shared/upgrade/system';
import { api, useGet, useSend } from '../../../app/api';
import { Empty, Loading, Pill, Segmented, Select, Toggle } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import { when } from './words';

const STATES = Object.keys(WISH_STATES) as WishState[];
function Item({ w, on, pick }: { w: Wish; on: boolean; pick: (on: boolean) => void }) {
  const [note, setNote] = useState(w.note);
  const save = useSend((b: { state?: WishState; note?: string }) => api.patch(`/wishes/${w.id}`, b), { refresh: ['/wishes'], done: tr('Сохранено') });
  return (
    <li className="wish">
      <label className="wish-pick"><input type="checkbox" aria-label={tr('Выбрать для выгрузки')} checked={on} onChange={(e) => pick(e.target.checked)} /></label>
      <div>
        <p className="wish-head"><Pill color={w.kind === 'bug' ? 'red' : 'blue'}>{tr(WISH_KINDS[w.kind])}</Pill> <span>{w.user?.name}</span> <time>{when(w.createdAt)}</time></p>
        <p className="wish-text">{w.text}</p>
        <p className="hint">{w.page && <Link href={w.page} className="link">{tr('Открыть страницу')}</Link>} {w.fileId && <a className="link" href={`/api/files/${w.fileId}`} target="_blank" rel="noopener noreferrer"><ImageIcon size={14} aria-hidden="true" /> {tr('Снимок экрана')}</a>} <span>{tr('версия {version}', { version: w.version })}</span></p>
        <div className="wish-answer">
          <Select label={tr('Состояние')} value={w.state} options={STATES.map((s) => ({ value: s, label: tr(WISH_STATES[s]) }))} onChange={(state) => save.mutate({ state, note })} />
          <input className="input" aria-label={tr('Ответ автору')} placeholder={tr('Ответ автору')} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note.trim() !== w.note && save.mutate({ note })} />
        </div>
      </div>
    </li>
  );
}

export function Wishes() {
  const [state, setState] = useState<WishState | 'all'>('new');
  const [picked, setPicked] = useState(new Set<string>());
  const [shots, setShots] = useState(false);
  const { data, error } = useGet<{ items: Wish[]; more: boolean; counts: Partial<Record<WishState, number>> }>(`/wishes${state === 'all' ? '' : `?state=${state}`}`);
  const out = useSend(async () => {
    const doc = await api.post('/wishes/export', { ids: [...picked], shots });
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'crm-feedback.json' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, { done: tr('Файл сохранён'), onDone: () => setPicked(new Set()) });
  if (error && !data) return <p className="hint">{error.message}</p>;
  return (
    <div className="settings-parts sys-parts">
      <section>
        <p className="hint">{tr('Сюда попадает то, что сотрудники написали кнопкой «Предложить или сообщить об ошибке» в меню профиля. Разработчику ничего само не уходит: отметьте нужное, выгрузите файл и отправьте его сами.')}</p>
        <div className="sys-scroll"><Segmented label={tr('Состояние')} value={state} onChange={(v) => { setState(v); setPicked(new Set()); }} options={[...STATES.map((s) => ({ value: s, label: `${tr(WISH_STATES[s])}${data?.counts[s] ? ` ${data.counts[s]}` : ''}` })), { value: 'all' as const, label: tr('Все') }]} /></div>
        {!data ? <Loading /> : data.items.length === 0 ? <Empty title={tr('Здесь пусто')} text={state === 'new' ? tr('Новых пожеланий нет.') : undefined} /> : (
          <ul className="panel sys-list">{data.items.map((w) => <Item key={w.id} w={w} on={picked.has(w.id)} pick={(on) => setPicked((p) => { const n = new Set(p); if (on) n.add(w.id); else n.delete(w.id); return n; })} />)}</ul>
        )}
        {data?.more && <p className="hint">{tr('Показаны последние 50.')}</p>}
        {picked.size > 0 && (
          <div className="sys-export">
            <button type="button" className="btn primary" disabled={out.isPending} onClick={() => out.mutate()}>{tr('Выгрузить: {n}', { n: picked.size })}</button>
            <Toggle on={shots} onChange={setShots}>{tr('Вместе со снимками экрана')}</Toggle>
            <p className="hint">{tr('Имён в файле не будет. На снимках могут быть данные клиентов: посмотрите их перед отправкой.')}</p>
          </div>
        )}
      </section>
      <ChoiceGroupList group="wishes" />
    </div>
  );
}
