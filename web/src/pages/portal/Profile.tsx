// Карточка самого клиента: что администратор показал и что разрешил менять.
import { useState, type FormEvent } from 'react';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PortalProfile } from '@crm/shared/portal';
import { api, refresh, useGet, useSend } from '../../app/api';
import { FieldsForm } from '../../ui/fields';
import { Loading } from '../../ui/kit';
import { Value } from './Request';

export function Profile({ preview }: { preview: boolean }) {
  const { data, error } = useGet<PortalProfile>('/portal/profile');
  /** Правки держатся отдельно: пока человек печатает, обновление не сотрёт набранное. */
  const [changes, setChanges] = useState<RowData>({});
  const save = useSend(() => api.patch('/portal/profile', { data: changes }), { done: tr('Сохранено'), onDone: () => void refresh('/portal/profile', '/portal/me').then(() => setChanges({})) });
  if (error && !data) return <p className="portal-none">{error.message}</p>;
  if (!data) return <Loading />;
  const dirty = Object.keys(changes).length > 0;
  const shown = preview ? data.values : data.values.filter((v) => !data.form.some((f) => f.id === v.id));
  const labels = Object.fromEntries(data.values.flatMap((v) => (v.files ?? []).map((f) => [f.id, f.name])));
  const change = (next: RowData) => {
    save.reset();
    setChanges(Object.fromEntries(Object.entries(next).filter(([id, v]) => JSON.stringify(v ?? null) !== JSON.stringify(data.data[id] ?? null))));
  };
  return (
    <div className="portal-narrow">
      <h1>{tr('Мои данные')}</h1>
      {shown.length > 0 && <dl className="panel portal-fields">{shown.map((v) => <div key={v.id}><dt>{v.name}</dt><dd><Value v={v} /></dd></div>)}</dl>}
      {!preview && data.form.length > 0 && (
        <form className="portal-box" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate(); }}>
          <FieldsForm fields={data.form} values={{ ...data.data, ...changes }} onChange={change} errors={save.error?.fields} labels={labels} uploadUrl="/portal/profile/files" />
          {save.error && <p className="form-error" role="alert">{save.error.message}</p>}
          <button className="btn primary" disabled={!dirty || save.isPending}>{save.isPending ? tr('Сохраняем…') : tr('Сохранить')}</button>
        </form>
      )}
    </div>
  );
}
