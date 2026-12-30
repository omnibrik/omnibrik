// Правила для модулей: общие для компании и свои у отдельного модуля. Вопрос словами, варианты словами, редкое под «Дополнительно».
import { ChevronRight, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { LIMIT_KEYS, NO_OWN, PLUGIN_LIMITS, SEES_COVERED, SEES_PERSONAL, UPDATES, type LimitKey, type OwnRules, type PluginCard, type PluginLimits, type PluginRules } from '@crm/shared/plugin';
import { api, useGet, useSend } from '../../../app/api';
import { useDirectory, useIsAdmin } from '../../../app/session';
import { useUnsaved } from '../../../app/leave';
import { Empty, Field, IconButton, Loading, Picker, Radios, type Option } from '../../../ui/kit';
import { Note } from '../api/parts';
import { ChoiceGroupList } from '../Choices';
import { FRESH, type ModulesReply } from './parts';

const optionsOf = <T extends string>(list: Record<T, string>, hints: Partial<Record<T, string>> = {}): Option<T>[] => (Object.keys(list) as T[]).map((value) => ({ value, label: tr(list[value]), hint: hints[value] }));

/** Число можно стереть и набрать заново. Пустое поле: как у всех (base) либо прежнее значение. */
function Limit({ k, value, base, onChange }: { k: LimitKey; value: number | undefined; base?: number; onChange: (v: number | undefined) => void }) {
  const x = PLUGIN_LIMITS[k];
  const [text, setText] = useState(value === undefined ? '' : String(value));
  const n = Number(text);
  const wrong = text !== '' && (n < x.min || n > x.max);
  return (
    <label className="pm-limit">
      <span>{tr(x.name)}<small>{[x.about && tr(x.about), tr('От {min} до {max}', { min: x.min, max: x.max })].filter(Boolean).join('. ')}</small></span>
      <input className="input num" inputMode="numeric" aria-invalid={wrong || undefined} placeholder={base === undefined ? undefined : String(base)} value={text}
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '').slice(0, 6);
          setText(next);
          if (next === '') onChange(base === undefined ? x.start : undefined);
          else if (Number(next) >= x.min && Number(next) <= x.max) onChange(Number(next));
        }}
        onBlur={() => { if (wrong || (text === '' && base === undefined)) setText(String(value ?? '')); }} />
    </label>
  );
}
function Limits<T extends Partial<PluginLimits>>({ value, base, onChange }: { value: T; base?: PluginLimits; onChange: (v: T) => void }) {
  return (
    <div className="pm-limits">
      {LIMIT_KEYS.map((k) => (
        <Limit key={k} k={k} value={value[k]} base={base?.[k]} onChange={(n) => {
          const { [k]: _, ...rest } = value;
          onChange((n === undefined ? rest : { ...rest, [k]: n }) as T);
        }} />
      ))}
    </div>
  );
}
const More = ({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) => (
  <details className="pm-more" open={open}><summary><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /> {title}</summary><div>{children}</div></details>
);
const OPEN_HINT = () => tr('Код модуля увидит пароли, ключи и полные телефоны. Выбирайте, только если доверяете автору.');

function Known({ value, onChange }: { value: PluginRules['known']; onChange: (v: PluginRules['known']) => void }) {
  return (
    <div className="pm-known">
      {value.map((a, i) => (
        <div key={i}>
          <input className="input" aria-label={tr('Автор')} placeholder={tr('Автор')} maxLength={100} value={a.name} onChange={(e) => onChange(value.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
          <input className="input" aria-label={tr('Открытый ключ автора')} placeholder={tr('Открытый ключ')} maxLength={200} value={a.key} onChange={(e) => onChange(value.map((x, n) => (n === i ? { ...x, key: e.target.value.trim() } : x)))} />
          <IconButton label={tr('Убрать: {name}', { name: a.name || tr('автор') })} side="left" onClick={() => onChange(value.filter((_, n) => n !== i))}><X size={16} /></IconButton>
        </div>
      ))}
      <button type="button" className="add" onClick={() => onChange([...value, { name: '', key: '' }])}><Plus size={15} /> {tr('Автор')}</button>

    </div>
  );
}

function Form({ start }: { start: PluginRules }) {
  const admin = useIsAdmin();
  const [r, setR] = useState(start);
  const { catalog: _c, own: _o, ...mine } = r;
  const save = useSend(() => api.put('/modules/rules', mine), { refresh: FRESH, done: tr('Правила сохранены') });
  const set = (p: Partial<PluginRules>) => setR({ ...r, ...p });
  const dirty = JSON.stringify(r) !== JSON.stringify(start);
  useUnsaved(dirty);
  const lost = r.known.some((a) => !a.name.trim() || a.key.length < 40);
  return (
    <form className="pm-rules" onSubmit={(e: FormEvent) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate(); }}>
      <ChoiceGroupList group="modules" title={tr('Для всех модулей')} />
      <Field q={tr('Кто ставит модули?')} hint={tr('Администратор. Доверить это можно роли: в её правах есть «Ставить, обновлять и настраивать модули». Такой человек не даст модулю больше, чем может сам.')}><Link className="link" href="/people/roles">{tr('Открыть роли')}</Link></Field>
      <Field q={tr('Каким авторам вы доверяете?')} hint={tr('Список действует, если выше выбрано «Только от авторов из списка доверенных». Ключ автора виден перед установкой его модуля. Модули, которые подписала ваша компания, доверены всегда.')}><Known value={r.known} onChange={(known) => set({ known })} /></Field>
      <Field q={tr('Когда обновлять?')} hint={tr('Новую версию берём по адресу, с которого модуль поставлен. Если она просит больше прав, её в любом случае подтверждает человек.')}><Radios label={tr('Когда обновлять?')} options={optionsOf(UPDATES)} value={r.updates} onChange={(updates) => set({ updates })} /></Field>
      <Field q={tr('Что модулям видно в личных полях?')}><Radios label={tr('Что модулям видно в личных полях?')} options={optionsOf(SEES_PERSONAL)} value={r.personal} onChange={(personal) => set({ personal })} /></Field>
      <Field q={tr('Как модулям видны секреты и скрытая часть телефонов и почты?')}><Radios label={tr('Как модулям видны секреты?')} options={optionsOf(SEES_COVERED, { open: OPEN_HINT() })} value={r.covered} onChange={(covered) => set({ covered })} /></Field>
      <More title={tr('Дополнительно: пределы')}>
        <p className="hint">{tr('Пределы действуют на каждый модуль отдельно. Больше других можно дать одному модулю на его странице.')}</p>
        <Limits value={r.limits} onChange={(limits) => set({ limits })} />

      </More>
      {!admin && <p className="hint">{tr('Доверять новым авторам, открывать модулям больше и включать обновления без спроса может только администратор.')}</p>}
      <div className="row"><button className="btn primary" disabled={!dirty || lost || save.isPending}>{tr('Сохранить правила')}</button>{dirty && <button type="button" className="btn" onClick={() => setR(start)}>{tr('Отменить правки')}</button>}{lost && <span className="hint">{tr('Впишите имя и ключ каждого автора')}</span>}</div>
    </form>
  );
}
export function Rules() {
  const { data, error } = useGet<ModulesReply>('/modules');
  if (error) return <Empty title={tr('Правила не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  return <Form key={JSON.stringify(data.rules)} start={data.rules} />;
}

/** Правила одного модуля: то же самое, но первый вариант это «как у всех». */
export function OwnRulesForm({ m, common }: { m: PluginCard; common: PluginRules }) {
  const d = useDirectory();
  const [r, setR] = useState<OwnRules>(m.own);
  const save = useSend((x: OwnRules) => api.put(`/modules/rules/${m.id}`, x), { refresh: FRESH, done: tr('Правила модуля сохранены') });
  const set = (p: Partial<OwnRules>) => setR({ ...r, ...p });
  const dirty = JSON.stringify(r) !== JSON.stringify(m.own);
  useUnsaved(dirty);
  const own = JSON.stringify(m.own) !== JSON.stringify(NO_OWN);

  const ask = <T extends string>(q: string, list: Record<T, string>, value: T | null, base: T, onChange: (v: T | null) => void, hints?: Partial<Record<T, string>>) => (
    <Field q={q}><Radios label={q} options={[{ value: '' as T, label: tr('Как у всех'), hint: tr(list[base]) }, ...optionsOf(list, hints)]} value={(value ?? '') as T} onChange={(v) => onChange((v as string) === '' ? null : v)} /></Field>
  );
  const fields = m.bases.flatMap((b) => (d.base(b.id)?.fields ?? []).map((f) => ({ value: f.id, label: f.name, hint: b.name })));
  return (
    <form className="pm-rules" onSubmit={(e: FormEvent) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate(r); }}>
      {fields.length > 0 && <Field q={tr('Какие поля от него скрыть?')} hint={tr('Этих полей модуль не увидит совсем и не сможет изменить')}><Picker multiple label={tr('Скрытые поля')} placeholder={tr('Ничего не скрыто')} value={r.hide} options={fields} onChange={(hide) => set({ hide })} /></Field>}
      {m.personal ? ask(tr('Видит ли он личные поля?'), SEES_PERSONAL, r.personal, common.personal, (personal) => set({ personal })) : <Field q={tr('Видит ли он личные поля?')}><p className="hint">{tr('Нет: он об этом не просил.')}</p></Field>}
      {m.bases.length > 0 && ask(tr('Как ему видны секреты и скрытая часть телефонов и почты?'), SEES_COVERED, r.covered, common.covered, (covered) => set({ covered }), { open: OPEN_HINT() })}
      {/^https?:/.test(m.source) && ask(tr('Когда его обновлять?'), UPDATES, r.updates, common.updates, (updates) => set({ updates }))}
      <More title={tr('Дополнительно: свои пределы')} open={Object.keys(m.own.limits).length > 0}>
        <p className="hint">{tr('Пустое поле значит «как у всех»: такое число видно бледным.')}</p>
        <Limits value={r.limits} base={common.limits} onChange={(limits) => set({ limits })} />
      </More>
      {r.covered === 'open' && m.own.covered !== 'open' && <Note kind="danger">{OPEN_HINT()}</Note>}
      <div className="row wrap"><button className="btn primary" disabled={!dirty || save.isPending}>{tr('Сохранить правила')}</button>{dirty ? <button type="button" className="btn" onClick={() => setR(m.own)}>{tr('Отменить правки')}</button> : own && <button type="button" className="btn" disabled={save.isPending} onClick={() => save.mutate(NO_OWN)}>{tr('Вернуть как у всех')}</button>}</div>
    </form>
  );
}
