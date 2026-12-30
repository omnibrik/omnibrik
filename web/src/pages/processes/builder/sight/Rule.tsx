// Правило одного поля: короткий выбор из четырёх ответов и полная настройка.
import './sight.css';
import { useState } from 'react';
import { Lightbulb, Table2, TriangleAlert, X } from 'lucide-react';
import type { FieldDef } from '@crm/shared/fields';
import { mark, quoted, tr } from '@crm/shared/i18n';
import type { FormField } from '@crm/shared/process';
import { DELICATE, delicate, LATER, OPEN_BY, putRule, READY, readyOf, readyRule, SHOW_IDS, SHOWN, suggestion, viewerName, type FieldSight, type Later, type OpenBy, type Ready, type Show, type Viewer } from '@crm/shared/sight';
import { doubtOf } from '@crm/shared/sight-check';
import { IconButton, NumberField, Picker, Radios, Select } from '../../../../ui/kit';
import { say } from '../../../../ui/toast';
import { useStore } from '../../store';
import { useSight, type SightKit } from './look';

const showOptions = () => SHOW_IDS.map((id) => ({ value: id, label: tr(SHOWN[id]) }));
/** Общие участники, у которых в таблице нет своего столбца. */
const COMMON: Viewer[] = ['filler', 'doers'];

export function useRule(field: FormField) {
  const k = useSight();
  const patchDef = useStore((s) => s.patchDef);
  /** Одна правка меняет поле всюду, где оно стоит, и отменяется целиком. */
  const put = (see: FieldSight | undefined, key?: string) => {
    const { form, steps } = putRule(k.ctx.def, field.id, see);
    patchDef({ form, steps }, key && `${field.id}-${key}`);
  };
  return { k, put };
}
const wants = (f: FieldDef, see: FieldSight | undefined): string | null =>
  see?.rest === 'full' && f.type === 'secret' ? tr('Пароль или код увидит каждый, кому открыта заявка: значение покажется сразу, без кнопки') : null;

/** Четыре ответа. Их хватает почти всегда. */
function Answers({ field, onOwn }: { field: FormField; onOwn: () => void }) {
  const { k, put } = useRule(field);
  const value = readyOf(field);
  const later = field.see?.later;
  return (
    <Radios label={tr('Кому видно')} value={value}
      options={[...(Object.keys(READY) as Ready[]).map((id) => ({ value: id as string, label: tr(READY[id].name), hint: tr(READY[id].hint) })), { value: 'own', label: tr('Свой набор'), hint: value === 'own' ? describeRule(field, k) : tr('Для каждого участника отдельно') }]}
      onChange={(v) => (v === 'own' ? onOwn() : put({ ...readyRule(v as Ready), ...(later ? { later } : {}) }))} />
  );
}
const describeRule = (field: FormField, k: SightKit): string => {
  const { see } = field;
  if (!see) return tr('Для каждого участника отдельно');
  const list = see.who.map((x) => `${viewerName(x.who, k.ctx.def, k.names)}: ${tr(SHOWN[x.show]).toLowerCase()}`);
  return [...list, tr('Остальные: {show}', { show: tr(SHOWN[see.rest]).toLowerCase() })].join('. ');
};

/** Блок «Кому видно» в редакторе поля. */
export function SeeBlock({ field }: { field: FormField }) {
  const { showSight } = useStore.getState();
  const { k } = useRule(field);
  const [open, setOpen] = useState(false);
  const doubt = doubtOf(k.ctx.def, field, k.ctx.world.sight);
  const danger = wants(field, field.see);
  const now = readyOf(field);
  const warning = (danger ?? doubt) && <p className="see-doubt"><TriangleAlert size={15} aria-hidden="true" /> {danger ?? doubt}</p>;
  if (!open) {
    return (
      <section className="see-block" role="group" aria-label={tr('Кому видно')}>
        <p className="see-line">
          <span>{tr('Кому видно')}</span>
          <b>{now === 'all' ? tr('Видят все') : now === 'own' ? describeRule(field, k) : tr(READY[now].name)}</b>
          {k.editable && <button type="button" className="btn small" aria-expanded={false} aria-label={tr('Изменить, кому видно поле')} onClick={() => setOpen(true)}>{tr('Изменить')}</button>}
        </p>
        {warning}
      </section>
    );
  }
  return (
    <section className="see-block" role="group" aria-label={tr('Кому видно')}>
      <h4>{tr('Кому видно')}</h4>
      <Answers field={field} onOwn={() => showSight(field.id)} />
      {warning}
      <button type="button" className="link" onClick={() => showSight(field.id)}><Table2 size={14} aria-hidden="true" /> {tr('Открыть таблицу «Кто что видит»')}</button>
    </section>
  );
}

const LOOKS: Record<keyof typeof DELICATE, string> = { secret: mark('Похоже на пароль или код'), requisite: mark('Похоже на реквизиты или документ'), phone: mark('Похоже на телефон'), email: mark('Похоже на почту'), personal: mark('Похоже на личные данные') };
/** Подсказка по названию поля. Закрывает одним нажатием, а отказ запоминается в самом процессе. */
export function Suggest({ field }: { field: FormField }) {
  const { k, put } = useRule(field);
  const patchField = useStore((s) => s.patchField);
  const kind = delicate(field, k.rules);
  const offer = suggestion(field, k.rules);
  if (!k.editable || !kind || !offer || k.rules.kinds[kind].show !== 'ask') return null;
  return (
    <div className="see-offer" role="status">
      <Lightbulb size={16} aria-hidden="true" />
      <div>
        <p>{tr(LOOKS[kind])}. {tr('Закрыть точками, чтобы открывали кнопкой с записью в журнал?')}{offer.type === 'secret' && <> {tr('Тип поля станет «Секрет»: он хранится зашифрованным.')}</>}</p>
        <span className="row">
          <button type="button" className="btn small" onClick={() => patchField(field.id, offer)}>{tr('Закрыть точками')}</button>
          <button type="button" className="btn small" onClick={() => put(readyRule('all'))}>{tr('Оставить целиком')}</button>
        </span>
      </div>
    </div>
  );
}
/** Компания решила закрывать такие поля сразу: правило ставится, когда автор дописал название. */
export function useAutoRule(field: FormField): () => void {
  const { k } = useRule(field);
  return () => {
    const kind = delicate(field, k.rules);
    const offer = suggestion(field, k.rules);
    if (!k.editable || !kind || !offer || k.rules.kinds[kind].show !== 'dots') return;
    useStore.getState().patchField(field.id, offer);
    say(tr('Поле «{name}» закрыто точками: так решено для новых полей', { name: field.name }), () => useStore.getState().undo());
  };
}

/** Полная настройка поля: свой набор участников, кто открывает точки, срок хранения. */
export function RuleEditor({ field }: { field: FormField }) {
  const { k, put } = useRule(field);
  const see: FieldSight = field.see ?? { who: [], rest: 'full' };
  const patch = (next: Partial<FieldSight>, key?: string) => put({ ...see, ...next }, key);
  const from = k.taken.get(field.id);
  const own = readyOf(field) === 'own';
  const roles = k.ctx.d.roles.map((r): Viewer => `role:${r.id}`);
  const all = [...new Set<Viewer>([...COMMON, ...k.columns.map((c) => c.id), ...roles, ...see.who.map((x) => x.who)])];
  const name = (v: Viewer) => viewerName(v, k.ctx.def, k.names);
  const free = all.filter((v) => !see.who.some((x) => x.who === v));
  const setRow = (who: Viewer, show: Show) => patch({ who: see.who.map((x) => (x.who === who ? { ...x, show } : x)) });
  const later: Later = see.later ?? { do: 'keep', days: k.rules.later.days };
  const uses = k.ctx.world.sight?.uses[field.id];
  const covers = see.rest === 'dots' || see.who.some((x) => x.show === 'dots') || !!field.mask || field.type === 'secret';
  if (from) {
    return (
      <div className="see-rule">
        <p className="hint">{tr('Посчитано из: {list}. Поэтому его видят не шире, чем эти поля.', { list: from.map((id) => quoted(k.fields.find((f) => f.id === id)?.name ?? id)).join(', ') })}</p>
        <button type="button" className="btn small fit" onClick={() => put(field.see)}>{tr('Задать своё правило')}</button>
      </div>
    );
  }
  return (
    <div className="see-rule">
      <Answers field={field} onOwn={() => put({ ...see, who: see.who.length ? see.who : [{ who: 'starter', show: 'full' }] })} />
      {own && (
        <div className="see-own">
          {see.who.map((x) => (
            <div key={x.who} className="see-row">
              <span>{name(x.who)}</span>
              <Select label={tr('Что видит: {name}', { name: name(x.who) })} value={x.show} options={showOptions()} onChange={(show) => setRow(x.who, show)} />
              <IconButton label={tr('Убрать из набора: {name}', { name: name(x.who) })} side="left" onClick={() => patch({ who: see.who.filter((y) => y.who !== x.who) })}><X size={15} /></IconButton>
            </div>
          ))}
          <div className="see-row">
            <span>{tr('Все остальные')}</span>
            <Select label={tr('Что видят все остальные')} value={see.rest} options={showOptions()} onChange={(rest) => patch({ rest })} />
          </div>
          <Picker label={tr('Добавить участника')} placeholder={tr('Добавить участника или роль')} value={[]} options={free.map((v) => ({ value: v, label: name(v) }))} onChange={([v]) => v && patch({ who: [...see.who, { who: v as Viewer, show: 'full' }] })} />
          <p className="hint">{tr('Если человек подходит под несколько строк, действует самая широкая.')}</p>
        </div>
      )}
      {covers && (
        <>
          <h4>{tr('Как открывают точки')}</h4>
          <Select label={tr('Как открывают точки')} value={see.open ?? 'usual'} options={[{ value: 'usual', label: tr('Как решено в компании') }, ...Object.entries(OPEN_BY).map(([value, label]) => ({ value, label: tr(label) }))]}
            onChange={(v) => patch({ open: v === 'usual' ? undefined : (v as OpenBy) })} />
          {see.open !== 'no' && (
            <>
              <h4>{tr('Кто их открывает')}</h4>
              <Picker multiple label={tr('Кто открывает точки')} placeholder={tr('Как решено в компании: {who}', { who: OPENERS[k.choices.sightOpenWho] ? tr(OPENERS[k.choices.sightOpenWho]) : '' })} value={see.opens ?? []} options={all.filter((v) => v !== 'client' && v !== 'service').map((v) => ({ value: v, label: name(v) }))}
                onChange={(v) => patch({ opens: v.length ? (v as Viewer[]) : undefined })} />
              <p className="hint">{tr('Каждое открытие видно на странице «Кто что открывал». Администратор открывает всегда.')}</p>
            </>
          )}
        </>
      )}
      <h4>{tr('Когда заявка закрыта')}</h4>
      <Select label={tr('Что сделать со значением после закрытия заявки')} value={later.do} options={Object.entries(LATER).map(([value, label]) => ({ value, label: tr(label) }))} onChange={(v) => patch({ later: v === 'keep' ? undefined : { ...later, do: v as Later['do'] } })} />
      {later.do !== 'keep' && (
        <div className="row"><span>{tr('через')}</span><NumberField label={tr('Дней после закрытия')} min={0} max={3650} value={later.days} onChange={(days) => patch({ later: { ...later, days } }, 'days')} /><span>{tr('{n|день|дня|дней} после закрытия', { n: later.days })}</span></div>
      )}
      {later.do === 'erase' && <p className="see-doubt"><TriangleAlert size={15} aria-hidden="true" /> {tr('Вернуть стёртое нельзя никому. Значение исчезнет из заявки, задач, истории и отчётов.')}{uses?.length ? ` ${tr('Его ещё берут: {list}.', { list: uses.join(', ') })}` : ''}</p>}
      {field.see && <button type="button" className="link" onClick={() => put(undefined)}>{tr('Убрать правило: видеть будут как обычно')}</button>}
    </div>
  );
}
const OPENERS: Record<string, string> = { doers: mark('кто выполняет шаги'), works: mark('кто выполняет шаги и кто запустил'), lead: mark('ещё и руководитель команды'), admin: mark('только администратор') };
