// Настройки модуля. Записанный секрет сюда не приходит: видно только, что он есть, и его можно заменить.
import { useState, type FormEvent } from 'react';
import type { FieldDef, Json } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import type { PluginCard, SettingView } from '@crm/shared/plugin';
import { api, useSend } from '../../../app/api';
import { useCan, useDirectory } from '../../../app/session';
import { useUnsaved } from '../../../app/leave';
import { FieldInput } from '../../../ui/fields';
import { Picker } from '../../../ui/kit';
import { Note } from '../api/parts';
import { FRESH } from './parts';

/** Набранное число: с пробелами и запятой. Не число отправляется как есть, и сервер объясняет, что не так. */
export function readNumber(v: Json | undefined): Json {
  if (typeof v !== 'string') return v ?? null;
  const clean = v.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return clean === '' ? null : Number.isFinite(Number(clean)) ? Number(clean) : v;
}

function SecretInput({ s, value, onChange }: { s: SettingView; value: string | undefined; onChange: (v: string | undefined) => void }) {
  if (s.filled && value === undefined) {
    return (
      <div className="pm-secret">
        <span className="hint">{tr('Записан. Показать его нельзя, только заменить')}</span>
        <button type="button" className="btn small" onClick={() => onChange('')}>{tr('Заменить')}</button>
      </div>
    );
  }
  return (
    <div className="pm-secret">
      <input className="input" type="password" autoComplete="off" aria-label={s.name} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
      {s.filled && <button type="button" className="btn small" onClick={() => onChange(undefined)}>{tr('Оставить прежний')}</button>}
    </div>
  );
}

const TYPES = { text: 'text', long: 'long', number: 'number', bool: 'bool', choice: 'list' } as const;

export function SettingsForm({ m }: { m: PluginCard }) {
  const d = useDirectory();
  const keeper = useCan('modules');
  const [values, setValues] = useState<Record<string, Json>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const save = useSend(() => {
    const ready = Object.fromEntries(Object.entries(values).map(([id, v]) => [id, m.settings.find((s) => s.id === id)!.kind === 'number' ? readNumber(v) : v]));
    return api.put(`/modules/${m.id}/settings`, { values: ready, secrets });
  }, { refresh: [...FRESH, '/connections'], done: tr('Настройки сохранены'), onDone: () => { setValues({}); setSecrets({}); } });
  const now = (s: SettingView) => (Object.hasOwn(values, s.id) ? values[s.id] : s.value);
  const set = (id: string, v: Json) => setValues({ ...values, [id]: v, ...Object.fromEntries(m.settings.filter((x) => x.kind === 'field' && x.of === id && now(x)).map((x) => [x.id, null])) });
  const setSecret = (id: string, v: string | undefined) => setSecrets(({ [id]: _, ...rest }) => (v === undefined ? rest : { ...rest, [id]: v }));
  const dirty = Object.keys(values).length > 0 || Object.values(secrets).some((v) => v.trim());
  useUnsaved(dirty);

  const pick = (s: SettingView) => {
    const value = now(s);
    const options = s.kind === 'base' ? d.bases.map((b) => ({ value: b.id, label: b.name })) : s.kind === 'process' ? d.processes.map((p) => ({ value: p.id, label: p.name }))
      : (d.base(String(now(m.settings.find((x) => x.id === s.of)!) ?? ''))?.fields ?? []).map((f) => ({ value: f.id, label: f.name }));
    if (s.kind !== 'field' && !keeper) return <div className="locked">{options.find((o) => o.value === value)?.label ?? tr('Выбирает администратор')}</div>;
    if (s.kind === 'field' && !options.length) return <p className="hint">{tr('Сначала выберите базу')}</p>;
    return <Picker label={s.name} value={typeof value === 'string' ? [value] : []} options={options} onChange={([v]) => set(s.id, v ?? null)} />;
  };
  const input = (s: SettingView) => {
    if (s.kind === 'secret') return <SecretInput s={s} value={secrets[s.id]} onChange={(v) => setSecret(s.id, v)} />;
    if (s.kind === 'base' || s.kind === 'process' || s.kind === 'field') return pick(s);
    const field: FieldDef = { id: s.id, name: s.name, type: TYPES[s.kind], required: s.required, options: s.options.map((o) => ({ ...o, color: '' })) };
    return <FieldInput field={field} value={now(s)} invalid={!!save.error?.fields[s.id]} onChange={(v) => set(s.id, v)} />;
  };
  const access = m.settings.some((s) => (s.kind === 'base' || s.kind === 'process') && Object.hasOwn(values, s.id) && values[s.id]);
  return (
    <form className="form pm-settings" onSubmit={(e: FormEvent) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate(); }}>
      {m.settings.map((s) => (
        <div key={s.id} className="input-field">
          <span>{s.name}{s.required && <i className="must" title={tr('Обязательно')}>*</i>}</span>
          {input(s)}
          {save.error?.fields[s.id] && <small className="form-error" role="alert">{save.error.fields[s.id]}</small>}
          {(s.about || s.host) && <small className="hint">{[s.about, s.host && tr('Уходит только на {host}', { host: s.host })].filter(Boolean).join('. ')}</small>}
          {s.kind === 'number' && typeof s.value === 'number' && Object.hasOwn(values, s.id) && <small className="hint">{tr('Было: {value}', { value: s.value.toLocaleString(locale()) })}</small>}
        </div>
      ))}
      {access && <Note kind="warn">{tr('Вместе с выбором модуль получит доступ к этой базе или процессу: в тех пределах, которые вы одобрили при установке.')}</Note>}
      <div className="row"><button className="btn primary" disabled={!dirty || save.isPending}>{tr('Сохранить')}</button>{dirty && <button type="button" className="btn" onClick={() => { setValues({}); setSecrets({}); }}>{tr('Отменить правки')}</button>}</div>
    </form>
  );
}
