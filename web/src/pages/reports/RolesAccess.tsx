// Каким ролям открыт отчёт или раздел. Каждое нажатие сохраняется сразу.
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Loading } from '../../ui/kit';

interface GrantRow { roleId: string; objectId: string; rights: { view: boolean } }
export function RolesAccess({ object, id, hint }: { object: 'report' | 'section'; id: string; hint: string }) {
  const d = useDirectory();
  const { data, error } = useGet<GrantRow[]>(`/grants?object=${object}&objectId=${id}`);
  const put = useSend(({ roleId, view }: { roleId: string; view: boolean | null }) => api.put('/grants', { roleId, object, objectId: id, rights: view === null ? null : { view } }), { refresh: ['/grants', '/me', `/${object}s`] });
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  const own = (r: string) => data.find((g) => g.roleId === r && g.objectId === id)?.rights.view;
  const common = (r: string) => data.find((g) => g.roleId === r && g.objectId === '*')?.rights.view;
  return (
    <>
      <p className="hint">{hint}</p>
      <ul className="rp-roles">
        {d.roles.map((r) => {
          const admin = r.key === 'admin';
          return (
            <li key={r.id}>
              <label className="toggle">
                <input type="checkbox" role="switch" checked={admin || !!(own(r.id) ?? common(r.id))} disabled={admin || put.isPending} onChange={(e) => put.mutate({ roleId: r.id, view: e.target.checked === !!common(r.id) ? null : e.target.checked })} />
                <span className="role-name"><i className="dot" data-color={r.color} /> {r.name}</span>
              </label>
              {admin ? <small className="hint">{tr('Всегда видит всё')}</small> : common(r.id) && own(r.id) === undefined && <small className="hint">{object === 'report' ? tr('Роли открыты все отчёты') : tr('Роли открыты все разделы')}</small>}
            </li>
          );
        })}
      </ul>
    </>
  );
}
