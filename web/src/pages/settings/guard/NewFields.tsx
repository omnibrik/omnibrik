// «Новые поля»: что предложить автору процесса, когда он добавляет пароль, карту, телефон или личные данные.
import '../choices.css';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { dangerOfFields, DELICATE, DELICATE_IDS, LATER, NEW_SHOW, usualNewFields, type Later, type NewFields as Rules, type NewShow } from '@crm/shared/sight';
import { api, useGet, useSend } from '../../../app/api';
import { useCan } from '../../../app/session';
import { NumberField, Segmented, Select } from '../../../ui/kit';

/** Слова записываются, когда их дописали: иначе правило сохранялось бы на каждой букве. */
function Words({ label, value, onChange }: { label: string; value: string[]; onChange: (words: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  useEffect(() => setText(value.join(', ')), [value]);
  const put = () => {
    const next = [...new Set(text.split(/[,\n]/).map((x) => x.trim().toLowerCase()).filter((x) => x.length > 1))];
    if (next.join() !== value.join()) onChange(next);
    else setText(value.join(', '));
  };
  return <textarea className="input" rows={2} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={put} />;
}

export function NewFields() {
  const head = useId();
  const may = useCan('settings');
  const { data } = useGet<Rules>(may ? '/guard/fields' : null);
  const save = useSend((next: Rules) => api.put('/guard/fields', next), { refresh: ['/guard/fields', '/processes'], done: tr('Сохранено') });
  if (!may || !data) return null;
  const now = save.isPending ? save.variables : data;
  const put = (patch: Partial<Rules>) => save.mutate({ ...now, ...patch });
  const usual = usualNewFields();
  const danger = dangerOfFields(now);
  return (
    <section aria-labelledby={head} data-rules="new-fields">
      <h2 id={head}>{tr('Новые поля')}</h2>
      <p className="hint new-fields-hint">{tr('Конструктор узнаёт такие поля по названию и типу. Правило получают только новые поля, а автор процесса может выбрать другое.')}</p>
      <ul className="panel choices">
        {DELICATE_IDS.map((id) => {
          const x = now.kinds[id];
          const name = tr(DELICATE[id].name);
          const set = (patch: Partial<typeof x>) => put({ kinds: { ...now.kinds, [id]: { ...x, ...patch } } });
          return (
            <li key={id}>
              <h3>{name}</h3>
              <Segmented label={name} value={x.show} options={(Object.keys(NEW_SHOW) as NewShow[]).map((value) => ({ value, label: tr(NEW_SHOW[value]) }))} onChange={(show) => set({ show })} />
              {danger && x.show === 'full' && (id === 'secret' || id === 'requisite') && <p className="choice-danger"><TriangleAlert size={16} aria-hidden="true" /> {danger}</p>}
              <details className="choice-rare">
                <summary>{tr('По каким словам узнавать: {n}', { n: x.words.length })}</summary>
                <Words label={tr('{name}: слова через запятую', { name })} value={x.words} onChange={(words) => set({ words })} />
                {x.words.join() !== usual.kinds[id].words.join() && <button type="button" className="link" onClick={() => set({ words: usual.kinds[id].words })}>{tr('Вернуть обычные слова')}</button>}
              </details>
            </li>
          );
        })}
        <li>
          <h3>{tr('Что предложить сделать с таким полем, когда заявка закрыта?')}</h3>
          <div className="choice-number">
            <Select label={tr('После закрытия заявки')} value={now.later.do} options={Object.entries(LATER).map(([value, label]) => ({ value: value as Later['do'], label: tr(label) }))} onChange={(d) => put({ later: { ...now.later, do: d } })} />
          </div>
          {now.later.do !== 'keep' && <div className="choice-number"><span>{tr('через')}</span><NumberField label={tr('Дней после закрытия')} min={0} max={3650} value={now.later.days} onChange={(days) => put({ later: { ...now.later, days } })} /><span>{tr('{n|день|дня|дней} после закрытия', { n: now.later.days })}</span></div>}
          {now.later.do === 'erase' && <p className="choice-danger"><TriangleAlert size={16} aria-hidden="true" /> {tr('Стёртое не вернуть. Автор процесса увидит предупреждение перед публикацией')}</p>}
        </li>
        <li>
          <h3>{tr('Сколько человек могут видеть пароль или реквизиты целиком без предупреждения?')}</h3>
          <div className="choice-number"><NumberField label={tr('Человек без предупреждения')} min={1} max={10_000} value={now.crowd} onChange={(crowd) => put({ crowd })} /><span>{tr('{n|человек|человека|человек}', { n: now.crowd })}</span></div>
        </li>
      </ul>
    </section>
  );
}
