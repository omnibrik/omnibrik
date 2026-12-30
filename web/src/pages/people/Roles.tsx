import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { api, queryClient, useSend } from '../../app/api';
import { ColorPicker, Dialog, Empty, IconButton, Loading, PageHead, Picker, Pill, TextField } from '../../ui/kit';
import { PEOPLE, PEOPLE_WORD, useRoles, useTabs, type RoleRow } from './data';
import { SubNav } from './SubNav';

/** Название, цвет и описание. role: изменить, copyFrom: создать копию, без них: создать с нуля. onMade: роль завели по пути, поэтому с экрана не уходим. */
export function RoleDialog({ role, copyFrom, onMade, onClose }: { role?: Pick<RoleRow, 'id' | 'name' | 'color' | 'about'>; copyFrom?: string; onMade?: (id: string) => void; onClose: () => void }) {
  const [, go] = useLocation();
  const roles = useRoles();
  const [f, setF] = useState({ name: role?.name ?? '', color: role?.color ?? 'slate', about: role?.about ?? '' });
  const [from, setFrom] = useState(copyFrom ?? null);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const save = useSend(async () => {
    if (role) return api.patch(`/roles/${role.id}`, f);
    const made = await api.post<{ id: string }>('/roles', { ...f, copyFrom: from });
    if (onMade) onMade(made.id);
    else go(`/people/roles/${made.id}`);
    return made;
  }, { refresh: PEOPLE, done: role ? tr('Сохранено') : tr('Роль создана'), onDone: onClose });
  const error = (k: string) => save.error?.fields[k] && <small className="form-error" role="alert">{save.error.fields[k]}</small>;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={role ? tr('Название и цвет') : tr('Новая роль')}>
      <form onSubmit={submit}>
        <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={tr('Например, Старший смены')} />{error('name')}</label>
        <div className="input-field"><span>{tr('Цвет')}</span><ColorPicker value={f.color} onChange={(color) => set({ color })} /></div>
        <div className="input-field"><span>{tr('Чем занимается')}</span><TextField long label={tr('Чем занимается')} value={f.about} onChange={(about) => set({ about })} placeholder={tr('Одно предложение, чтобы роль не спутали с другой')} />{error('about')}</div>
        {!role && (
          <div className="input-field">
            <span>{tr('Взять права другой роли')}</span>
            <Picker label={tr('Взять права другой роли')} placeholder={tr('Начать без прав')} value={from ? [from] : []} onChange={([v]) => setFrom(v ?? null)} options={(roles.data ?? []).filter((r) => !r.admin).map((r) => ({ value: r.id, label: r.name, color: r.color, hint: r.about }))} />
            {error('copyFrom') || <small className="hint">{tr('Потом их можно изменить, вторая роль от этого не поменяется.')}</small>}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button className="btn primary" disabled={!f.name.trim() || save.isPending}>{role ? tr('Сохранить') : tr('Создать роль')}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function Roles() {
  const tabs = useTabs();
  const { data, error } = useRoles();
  const [creating, setCreating] = useState(false);
  const order = useSend((ids: string[]) => api.put('/roles/order', { ids }), { refresh: ['/roles', '/directory'] });
  if (error) return <Empty title={tr('Роли не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const shift = (i: number, by: number) => {
    const next = [...data];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    queryClient.setQueryData(['/roles'], next);
    order.mutate(next.map((r) => r.id));
  };
  return (
    <div className="page">
      <PageHead title={tr('Роли')} about={tr('Роль решает, что человек видит и может делать. Если ролей несколько, их права складываются')} actions={<button type="button" className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> {tr('Создать роль')}</button>} />
      <SubNav label={tr('Сотрудники')} tabs={tabs} />
      <div className="panel">
        {data.map((r, i) => (
          <div key={r.id} className="role-row">
            <Link href={`/people/roles/${r.id}`} className="plain-row">
              <span><Pill color={r.color}>{r.name}</Pill>{r.about && <small>{r.about}</small>}</span>
              <span className="hint">{count(r.people, PEOPLE_WORD)}</span>
            </Link>
            <span className="role-order">
              <IconButton label={tr('Выше: {name}', { name: r.name })} side="left" disabled={!i} onClick={() => shift(i, -1)}><ArrowUp size={15} /></IconButton>
              <IconButton label={tr('Ниже: {name}', { name: r.name })} side="left" disabled={i === data.length - 1} onClick={() => shift(i, 1)}><ArrowDown size={15} /></IconButton>
            </span>
          </div>
        ))}
      </div>
      {creating && <RoleDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
