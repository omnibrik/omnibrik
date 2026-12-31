// Доступ ролей к базе: что можно делать и какие поля видны. Каждое изменение сохраняется сразу.
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { FULL_BASE, NO_BASE, SCOPES, type BaseGrant, type Scope } from '@crm/shared/rights';
import { isComputed, type FieldDef } from '@crm/shared/fields';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Loading, Segmented, Select } from '../../ui/kit';
import { GuardButton } from '../settings/guard/Rights';

interface GrantRow { roleId: string; objectId: string; rights: BaseGrant }
const SCOPE = (Object.keys(SCOPES) as Scope[]).map((s) => ({ value: s, label: SCOPES[s] }));

export function Access({ baseId, fields }: { baseId: string; fields: FieldDef[] }) {
  const d = useDirectory();
  const url = `/grants?object=base&objectId=${baseId}`;
  const { data, error } = useGet<GrantRow[]>(url);
  const [fieldsOf, setFieldsOf] = useState<string | null>(null);
  const put = useSend(({ roleId, rights }: { roleId: string; rights: BaseGrant | null }) => api.put('/grants', { roleId, object: 'base', objectId: baseId, rights }), { refresh: ['/grants', '/directory', '/me', `/bases/${baseId}`, '/bases'] });
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  const own = (roleId: string) => data.find((g) => g.roleId === roleId && g.objectId === baseId)?.rights;
  const common = (roleId: string) => data.find((g) => g.roleId === roleId && g.objectId === '*')?.rights;
  const rightsOf = (roleId: string): BaseGrant => ({ ...NO_BASE, ...(own(roleId) ?? common(roleId)) });
  const change = (roleId: string, patch: Partial<BaseGrant>) => {
    const next = { ...rightsOf(roleId), ...patch };
    // Менять и удалять можно только то, что видно.
    const rank: Scope[] = ['none', 'own', 'team', 'all'];
    if (patch.view) for (const k of ['edit', 'remove', 'reveal'] as const) if (rank.indexOf(next[k] ?? 'none') > rank.indexOf(patch.view)) next[k] = patch.view;
    if (patch.edit && rank.indexOf(patch.edit) > rank.indexOf(next.view)) next.view = patch.edit;
    if (patch.remove && rank.indexOf(patch.remove) > rank.indexOf(next.view)) next.view = patch.remove;
    if (patch.export && next.view === 'none') next.view = 'own';
    put.mutate({ roleId, rights: next });
  };
  const role = d.role(fieldsOf);
  const picked = fieldsOf ? rightsOf(fieldsOf) : null;
  const limits = (g: BaseGrant) => {
    const known = (ids: string[]) => ids.filter((id) => fields.some((f) => f.id === id)).length;
    const [h, r] = [known(g.hidden), known(g.readonly.filter((id) => !g.hidden.includes(id)))];
    return h || r ? [h && tr('скрыто {n}', { n: h }), r && tr('только чтение {n}', { n: r })].filter(Boolean).join(', ') : tr('Все');
  };
  const setField = (id: string, mode: 'edit' | 'read' | 'hide') =>
    change(fieldsOf!, { hidden: [...picked!.hidden.filter((x) => x !== id), ...(mode === 'hide' ? [id] : [])], readonly: [...picked!.readonly.filter((x) => x !== id), ...(mode === 'read' ? [id] : [])] });

  return (
    <>
      <p className="hint">{tr('«Свои» это строки, где сотрудник ответственный, «Своей команды» ещё и строки его команды. Если у человека несколько ролей, права складываются.')}</p>
      <div className="access-wrap">
        <table className="access">
          <thead><tr><th>{tr('Роль')}</th><th>{tr('Видит')}</th><th>{tr('Добавляет')}</th><th>{tr('Меняет')}</th><th>{tr('Удаляет')}</th><th>{tr('Загружает')}</th><th>{tr('Выгружает')}</th><th>{tr('Поля')}</th><th>{tr('Защита')}</th></tr></thead>
          <tbody>
            {d.roles.map((r) => {
              const admin = r.key === 'admin';
              const g = admin ? FULL_BASE : rightsOf(r.id);
              const box = (key: 'create' | 'import' | 'export', label: string) => <input type="checkbox" checked={g[key]} disabled={admin || put.isPending} aria-label={`${r.name}: ${label}`} onChange={(e) => change(r.id, { [key]: e.target.checked })} />;
              const scope = (key: 'view' | 'edit' | 'remove', label: string) => (admin ? <span className="hint">{tr('Все')}</span> : <Select label={`${r.name}: ${label}`} value={g[key]} options={SCOPE} onChange={(v) => change(r.id, { [key]: v })} />);
              return (
                <tr key={r.id}>
                  <th scope="row"><span className="role-name"><i className="dot" data-color={r.color} /> {r.name}</span>{!admin && own(r.id) && common(r.id) && <button type="button" className="link" onClick={() => put.mutate({ roleId: r.id, rights: null })}>{tr('Как во всех базах')}</button>}{!admin && !own(r.id) && common(r.id) && <small className="hint">{tr('Общее правило роли')}</small>}</th>
                  <td>{scope('view', tr('видит'))}</td>
                  <td>{box('create', tr('добавляет'))}</td>
                  <td>{scope('edit', tr('меняет'))}</td>
                  <td>{scope('remove', tr('удаляет'))}</td>
                  <td>{box('import', tr('загружает'))}</td>
                  <td>{box('export', tr('выгружает'))}</td>
                  <td>{admin ? <span className="hint">{tr('Все')}</span> : <button type="button" className="btn small" disabled={g.view === 'none' && !g.create} onClick={() => setFieldsOf(r.id)}>{limits(g)}</button>}</td>
                  <td>{admin ? <span className="hint">{tr('Открывает всё')}</span> : <GuardButton role={r.name} base={d.base(baseId)?.name ?? ''} grant={g} disabled={g.view === 'none'} onSave={(patch) => change(r.id, patch)} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Dialog open={!!fieldsOf} onOpenChange={() => setFieldsOf(null)} wide title={tr('Поля для роли «{name}»', { name: role?.name ?? '' })} about={tr('Скрытое поле нельзя увидеть, найти поиском и выгрузить. Личные поля дополнительно закрыты правом «Видеть личные данные».')}>
        <div className="field-access">
          {picked && fields.map((f) => (
            <div key={f.id} className="field-access-row">
              <span>{f.name}{f.personal && <small className="hint"> {tr('личное')}</small>}{f.owner && picked.hidden.includes(f.id) && <small className="hint"> {tr('его видно как ответственного за строку')}</small>}</span>
              <Segmented label={f.name} value={picked.hidden.includes(f.id) ? 'hide' : picked.readonly.includes(f.id) ? 'read' : 'edit'} onChange={(m) => setField(f.id, m)}
                options={[{ value: 'edit', label: isComputed(f) ? tr('Видит') : tr('Видит и меняет') }, ...(isComputed(f) ? [] : [{ value: 'read' as const, label: tr('Только видит') }]), { value: 'hide', label: tr('Не видит') }]} />
            </div>
          ))}
        </div>
      </Dialog>
    </>
  );
}
