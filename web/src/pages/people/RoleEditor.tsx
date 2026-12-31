// Конструктор роли. Каждое изменение сохраняется сразу и действует на следующий же запрос сотрудника.
import { ArrowLeft, ChevronDown, ChevronRight, Copy, Eye, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { isComputed } from '@crm/shared/fields';
import { count } from '@crm/shared/plural';
import { baseGrant, calculatorVisible, can, CAPS, inboxScope, isAdmin, LEAD_DEFAULT, LEAD_IDS, LEAD_NEEDS, LEAD_RIGHTS, MONEY_CAPS, NO_BASE, NO_PROCESS, processGrant, reportVisible, SCOPES, sectionVisible, type BaseGrant, type LeadGrant, type ProcessGrant, type Scope } from '@crm/shared/rights';
import { api, queryClient, refresh, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { MENU } from '../../app/Shell';
import { RoleTalk } from '../talk/RoleTalk';
import { GuardButton } from '../settings/guard/Rights';
import { Dialog, Empty, Icon, IconButton, Loading, Picker, Pill, Segmented, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { PEOPLE, PEOPLE_WORD, useRoles, type GrantRow, type Objects, type RoleCard } from './data';
import { accessOf, capGroups, findGrant, summary, withBase } from './rights';
import { RoleDialog } from './Roles';

const SCOPE = (Object.keys(SCOPES) as Scope[]).map((s) => ({ value: s, label: { none: tr('Нет'), own: tr('Свои'), team: tr('Своей команды'), all: tr('Все') }[s] }));
type Put = (object: GrantRow['object'], objectId: string, rights: unknown) => void;

/** Подпись строки: своя настройка или правило по умолчанию, и как к нему вернуться. */
function RowName({ icon, color, name, own, from, onReset, children }: { icon?: string; color?: string; name: string; own: boolean; from: string; onReset?: () => void; children?: ReactNode }) {
  return (
    <th scope="row">
      <span className="rights-name" data-own={own || undefined}>
        {children}
        {icon && <span data-color={color} className="rights-icon"><Icon name={icon} size={16} /></span>}
        <span>{name}<small>{own ? tr('Своя настройка') : from}</small></span>
        {own && onReset && <IconButton label={tr('Вернуть: {from}', { from: from.toLowerCase() })} side="right" onClick={onReset}><RotateCcw size={14} /></IconButton>}
      </span>
    </th>
  );
}
const Check = ({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) => <td className="mid"><label><input type="checkbox" aria-label={label} checked={on} onChange={(e) => onChange(e.target.checked)} /></label></td>;

function BasesTable({ role, objects, put }: { role: RoleCard; objects: Objects; put: Put }) {
  const access = accessOf(role);
  const [fieldsOf, setFieldsOf] = useState<string | null>(null);
  const common = findGrant(role.grants, 'base', '*')?.rights as BaseGrant | undefined;
  const base = objects.bases.find((b) => b.id === fieldsOf);
  const picked = base && baseGrant(access, base.id);
  const line = (id: string, name: string, g: BaseGrant, head: ReactNode, fields?: ReactNode) => {
    const set = (patch: Partial<BaseGrant>) => put('base', id, withBase(g, patch));
    const scope = (key: 'view' | 'edit' | 'remove', label: string) => <td><Select label={`${name}: ${label}`} value={g[key]} options={SCOPE} onChange={(v) => set({ [key]: v })} /></td>;
    return (
      <tr key={id} data-default={id === '*' || undefined}>
        {head}
        {scope('view', tr('видит'))}
        <Check label={tr('{name}: добавляет', { name })} on={g.create} onChange={(create) => set({ create })} />
        {scope('edit', tr('меняет'))}
        {scope('remove', tr('удаляет'))}
        <Check label={tr('{name}: загружает', { name })} on={g.import} onChange={(v) => set({ import: v })} />
        <Check label={tr('{name}: выгружает', { name })} on={g.export} onChange={(v) => set({ export: v })} />
        <td>{fields}</td>
        <td><GuardButton role={role.name} base={name} grant={g} disabled={g.view === 'none'} onSave={set} /></td>
      </tr>
    );
  };
  const limits = (b: Objects['bases'][number], g: BaseGrant) => {
    const has = (ids: string[]) => b.fields.filter((f) => ids.includes(f.id)).length;
    const [h, r] = [has(g.hidden), b.fields.filter((f) => g.readonly.includes(f.id) && !g.hidden.includes(f.id)).length];
    return h || r ? [h && tr('скрыто {n}', { n: h }), r && tr('только чтение {n}', { n: r })].filter(Boolean).join(', ') : tr('Все');
  };
  const setField = (id: string, mode: 'edit' | 'read' | 'hide') =>
    put('base', base!.id, { ...picked!, hidden: [...picked!.hidden.filter((x) => x !== id), ...(mode === 'hide' ? [id] : [])], readonly: [...picked!.readonly.filter((x) => x !== id && !picked!.hidden.includes(x)), ...(mode === 'read' ? [id] : [])] });
  return (
    <>
      <div className="rights-wrap">
        <table className="rights">
          <thead><tr><th>{tr('База')}</th><th>{tr('Видит')}</th><th>{tr('Добавляет')}</th><th>{tr('Меняет')}</th><th>{tr('Удаляет')}</th><th>{tr('Загружает')}</th><th>{tr('Выгружает')}</th><th>{tr('Поля')}</th><th>{tr('Защита')}</th></tr></thead>
          <tbody>
            {line('*', tr('По умолчанию'), common ?? NO_BASE, <th scope="row"><span className="rights-name"><span>{tr('По умолчанию')}<small>{tr('Для баз без своей настройки и для новых')}</small></span></span></th>)}
            {objects.bases.map((b) => {
              const g = baseGrant(access, b.id);
              const own = !!findGrant(role.grants, 'base', b.id);
              return line(b.id, b.name, g, <RowName icon={b.icon} name={b.name} own={own} from={tr('По умолчанию')} onReset={() => put('base', b.id, null)} />,
                <button type="button" className="btn small" disabled={g.view === 'none' && !g.create} onClick={() => setFieldsOf(b.id)}>{limits(b, g)}</button>);
            })}
          </tbody>
        </table>
      </div>
      <Dialog wide open={!!base} onOpenChange={() => setFieldsOf(null)} title={tr('Поля базы «{name}»', { name: base?.name ?? '' })} about={tr('Скрытое поле нельзя увидеть, найти поиском и выгрузить. Личные поля дополнительно закрыты правом «Видеть личные данные».')}>
        <div className="rights-fields">
          {base && picked && base.fields.map((f) => (
            <div key={f.id}>
              <span>{f.name}{f.personal && <small className="hint"> {can(access, 'personal') ? tr('личное') : tr('личное, роль его не видит')}</small>}{f.owner && picked.hidden.includes(f.id) && <small className="hint"> {tr('его видно как ответственного за строку')}</small>}</span>
              <Segmented label={f.name} value={picked.hidden.includes(f.id) ? 'hide' : picked.readonly.includes(f.id) ? 'read' : 'edit'} onChange={(m) => setField(f.id, m)}
                options={[{ value: 'edit', label: isComputed(f) ? tr('Видит') : tr('Видит и меняет') }, ...(isComputed(f) ? [] : [{ value: 'read' as const, label: tr('Только видит') }]), { value: 'hide', label: tr('Не видит') }]} />
            </div>
          ))}
        </div>
      </Dialog>
    </>
  );
}

function ProcessTable({ role, objects, put }: { role: RoleCard; objects: Objects; put: Put }) {
  const access = accessOf(role);
  const [open, setOpen] = useState<Set<string>>(() => new Set(objects.processes.filter((p) => findGrant(role.grants, 'process', p.id)).map((p) => p.kindId)));
  const common = (findGrant(role.grants, 'kind', '*')?.rights as ProcessGrant | undefined) ?? NO_PROCESS;
  const line = (object: 'kind' | 'process', id: string, name: string, g: ProcessGrant, head: ReactNode) => (
    <tr key={id} data-default={id === '*' || undefined} data-nested={object === 'process' || undefined}>
      {head}
      <Check label={tr('{name}: запускает', { name })} on={g.start} onChange={(start) => put(object, id, { ...g, start })} />
      <td><Select label={tr('{name}: следит', { name })} value={g.watch} options={SCOPE} onChange={(watch) => put(object, id, { ...g, watch })} /></td>
      <Check label={tr('{name}: меняет', { name })} on={g.edit} onChange={(edit) => put(object, id, { ...g, edit })} />
    </tr>
  );
  return (
    <div className="rights-wrap">
      <table className="rights narrow">
        <thead><tr><th>{tr('Вид или процесс')}</th><th>{tr('Запускает')}</th><th>{tr('Следит за заявками')}</th><th>{tr('Меняет процесс')}</th></tr></thead>
        <tbody>
          {line('kind', '*', tr('По умолчанию'), common, <th scope="row"><span className="rights-name"><span>{tr('По умолчанию')}<small>{tr('Для видов без своей настройки и для новых')}</small></span></span></th>)}
          {objects.kinds.flatMap((k) => {
            const list = objects.processes.filter((p) => p.kindId === k.id);
            const shown = open.has(k.id);
            const toggle = () => setOpen((s) => { const n = new Set(s); if (!n.delete(k.id)) n.add(k.id); return n; });
            return [
              line('kind', k.id, k.name, processGrant(access, '', k.id),
                <RowName icon={k.icon} color={k.color} name={k.name} own={!!findGrant(role.grants, 'kind', k.id)} from={tr('По умолчанию')} onReset={() => put('kind', k.id, null)}>
                  <button type="button" className="icon-btn" aria-expanded={shown} aria-label={tr('Процессы вида «{name}»', { name: k.name })} disabled={!list.length} onClick={toggle}>{shown ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button>
                </RowName>),
              ...(shown ? list.map((p) => line('process', p.id, p.name, processGrant(access, p.id, k.id), <RowName icon={p.icon} name={p.name} own={!!findGrant(role.grants, 'process', p.id)} from={tr('Как у вида')} onReset={() => put('process', p.id, null)} />)) : []),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function ViewList({ role, object, list, put, all }: { role: RoleCard; object: 'section' | 'report' | 'calculator'; list: { id: string; name: string }[]; put: Put; all: string }) {
  const access = accessOf(role);
  const visible = { section: sectionVisible, report: reportVisible, calculator: calculatorVisible }[object];
  const common = !!(findGrant(role.grants, object, '*')?.rights as { view: boolean } | undefined)?.view;
  return (
    <div className="rights-list">
      <Toggle on={common} onChange={(view) => put(object, '*', view ? { view } : null)}>{all}</Toggle>
      {list.map((x) => {
        const own = !!findGrant(role.grants, object, x.id);
        return (
          <div key={x.id} className="rights-item">
            {/* Совпало с правилом по умолчанию: своя запись не нужна. */}
            <Toggle on={!!visible(access, x.id)} onChange={(view) => put(object, x.id, view === common ? null : { view })}>{x.name}</Toggle>
            {own && <small className="hint">{tr('отличается от правила')}</small>}
          </div>
        );
      })}
    </div>
  );
}

/** Что роль даёт тому, кто руководит командой. Нетронутая отметка действует как обычно. */
function LeadList({ role, put }: { role: RoleCard; put: Put }) {
  const me = useMe();
  const own = (findGrant(role.grants, 'lead', '*')?.rights ?? {}) as LeadGrant;
  const changed = LEAD_IDS.some((id) => own[id] !== undefined && own[id] !== LEAD_DEFAULT[id]);
  return (
    <section className="rights-section">
      <h2>{tr('Если руководит командой')}</h2>
      <p className="hint">{tr('Что открыто руководителю о людях его команд и тех, что внутри них. Кто никем не руководит, тому эти отметки ничего не дают.')}</p>
      <div className="lead-list">
        {LEAD_IDS.map((id) => {
          const on = own[id] ?? LEAD_DEFAULT[id];
          const mine = LEAD_NEEDS[id].some((c) => can(me.access, c));
          return (
            <div key={id}>
              <label className="toggle" title={mine || on ? undefined : tr('Нельзя открыть то, что не открыто вам')}>
                <input type="checkbox" role="switch" checked={on} disabled={!mine && !on} onChange={(e) => put('lead', '*', { ...own, [id]: e.target.checked })} />
                <span>{LEAD_RIGHTS[id]}</span>
              </label>
              {own[id] !== undefined && own[id] !== LEAD_DEFAULT[id] && <small className="hint">{LEAD_DEFAULT[id] ? tr('обычно включено') : tr('обычно выключено')}</small>}
            </div>
          );
        })}
      </div>
      {changed && <button type="button" className="btn small" onClick={() => put('lead', '*', null)}><RotateCcw size={14} /> {tr('Вернуть как обычно')}</button>}
    </section>
  );
}

/** Пока своя компания одна, выбирать не из чего, и раздела нет. */
function CompaniesList({ role, put }: { role: RoleCard; put: Put }) {
  const list = useDirectory().companies ?? [];
  const access = accessOf(role);
  const only = access.roles[0].companies;
  if ((list.length < 2 && !only) || !MONEY_CAPS.some((c) => can(access, c))) return null;
  return (
    <section className="rights-section">
      <h2>{tr('Финансы каких компаний')}</h2>
      <p className="hint">{tr('Если отметить не все компании, то счета, операции, отчёты и зарплата остальных для роли закрыты.')}</p>
      <div className="rights-list">
        <Toggle on={!only} onChange={(every) => put('companies', '*', every ? null : { only: list.map((c) => c.id) })}>{tr('Все компании, включая новые')}</Toggle>
        {only && list.map((c) => <div key={c.id} className="rights-item"><Toggle on={only.includes(c.id)} onChange={(on) => put('companies', '*', { only: on ? [...only, c.id] : only.filter((x) => x !== c.id) })}>{c.name}</Toggle></div>)}
      </div>
    </section>
  );
}

function Preview({ role, objects, onClose }: { role: RoleCard; objects: Objects; onClose: () => void }) {
  const me = useMe();
  const access = accessOf(role);
  const sections = objects.sections.filter((s) => sectionVisible(access, s.id));
  const inside: Record<string, string[]> = {
    '/bases': objects.bases.map((b) => ({ b, g: baseGrant(access, b.id) })).filter(({ g }) => g.view !== 'none' || g.create).map(({ b, g }) => `${b.name}: ${g.view === 'none' ? tr('только добавить строку') : { all: tr('все строки'), team: tr('строки команды'), own: tr('свои строки') }[g.view]}`),
    '/processes': objects.processes.map((p) => ({ p, g: processGrant(access, p.id, p.kindId) })).filter(({ g }) => g.start || g.edit || g.watch !== 'none').map(({ p, g }) => `${p.name}: ${[g.start && tr('запуск'), g.watch !== 'none' && tr('контроль'), g.edit && tr('настройка')].filter(Boolean).join(', ')}`),
    '/reports': objects.reports.filter((r) => reportVisible(access, r.id)).map((r) => r.name),
    '/calculators': objects.calculators.filter((c) => calculatorVisible(access, c.id)).map((c) => c.name),
  };
  const items = MENU.filter((m) => m.show({ ...me, access, sections }));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Меню роли «{name}»', { name: role.name })} about={tr('Так выглядит меню у человека с одной этой ролью. Если ролей несколько, он видит пункты каждой.')}>
      <ul className="preview">
        {items.map(({ path, name, icon: I }) => (
          <li key={path}>
            <span className="preview-item"><I size={17} aria-hidden="true" /> {tr(name)}</span>
            {inside[path]?.length ? <ul>{inside[path].map((x) => <li key={x}>{x}</li>)}</ul> : null}
          </li>
        ))}
        {sections.map((s) => <li key={s.id}><span className="preview-item"><Icon name={s.icon} size={17} /> {s.name}</span></li>)}
      </ul>
    </Dialog>
  );
}

function DeleteDialog({ role, onClose }: { role: RoleCard; onClose: () => void }) {
  const [, go] = useLocation();
  const roles = useRoles();
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const remove = useSend(() => api.post(`/roles/${role.id}/delete`, { moveTo }), {
    done: tr('Роль удалена'),
    onDone: () => {
      go('/people/roles');
      void refresh(...PEOPLE.filter((p) => p !== '/roles'));
      queryClient.removeQueries({ queryKey: [`/roles/${role.id}`] });
      void refresh('/roles');
    },
  });
  if (role.usedIn.length) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Роль нужна процессам')}>
        <p>{tr('Она выполняет шаги в процессах: {list}. Выберите там другую роль и дождитесь, когда закончатся начатые заявки. После этого роль можно будет удалить.', { list: role.usedIn.map((n) => tr('«{n}»', { n })).join(', ') })}</p>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Понятно')}</button></div>
      </Dialog>
    );
  }
  if (role.places.length) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Роль ещё указана')}>
        <p>{tr('Сначала выберите там другую роль, иначе эти настройки перестанут работать:')}</p>
        <ul className="facts">{role.places.map((x) => <li key={x}>{x}</li>)}</ul>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Понятно')}</button></div>
      </Dialog>
    );
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Удалить роль «{name}»?', { name: role.name })} about={tr('Вернуть её будет нельзя. История действий сохранится.')}>
      {role.people.length > 0 && (
        <div className="input-field">
          <span>{tr('На какую роль перевести людей ({n})', { n: role.people.length })}</span>
          <Picker label={tr('Новая роль')} placeholder={tr('Выберите роль')} value={moveTo ? [moveTo] : []} onChange={([v]) => setMoveTo(v ?? null)} options={(roles.data ?? []).filter((r) => r.id !== role.id && !r.admin).map((r) => ({ value: r.id, label: r.name, color: r.color, hint: r.about }))} />
          <small className="hint">{role.people.length > 6 ? tr('{list} и другие', { list: role.people.slice(0, 6).map((p) => p.name).join(', ') }) : role.people.map((p) => p.name).join(', ')}</small>
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
        <button type="button" className="btn danger" disabled={remove.isPending || (role.people.length > 0 && !moveTo)} onClick={() => remove.mutate()}>{tr('Удалить роль')}</button>
      </div>
    </Dialog>
  );
}

export function RoleEditor({ id }: { id: string }) {
  const me = useMe();
  const admin = isAdmin(me.access);
  const url = `/roles/${id}`;
  const { data: role, error } = useGet<RoleCard>(url);
  const objects = useGet<Objects>('/roles/objects');
  const [dialog, setDialog] = useState<'name' | 'copy' | 'delete' | 'preview' | null>(null);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const words = useMemo(() => role && objects.data && summary(role, objects.data), [role, objects.data]);
  const mark = useSend((hireable: boolean) => api.patch(url, { hireable }), { refresh: ['/roles', '/users'] });
  const sign = useSend((watermark: boolean) => api.patch(url, { watermark }), { refresh: ['/roles', '/me'] });
  if (error || objects.error) return <Empty title={tr('Роль не открылась')} text={(error ?? objects.error)!.message}><Link href="/people/roles" className="btn">{tr('Ко всем ролям')}</Link></Empty>;
  if (!role || !objects.data || !words) return <Loading />;

  /** Экран меняется сразу, а на сервер изменения уходят по одному в том же порядке. */
  const put: Put = (object, objectId, rights) => {
    queryClient.setQueryData<RoleCard>([url], (r) => r && { ...r, grants: [...r.grants.filter((g) => g.object !== object || g.objectId !== objectId), ...(rights === null ? [] : [{ object, objectId, rights }])] });
    line.current = line.current
      .then(() => api.put('/grants', { roleId: id, object, objectId, rights }))
      .then(() => refresh('/users', '/directory', '/me'))
      .catch((e: Error) => { say(e.message); return refresh(url); });
  };
  const access = accessOf(role);
  const close = () => setDialog(null);
  return (
    <div className="page role-page">
      <Link href="/people/roles" className="link back"><ArrowLeft size={15} /> {tr('Все роли')}</Link>
      <header className="page-head">
        <div>
          <h1 className="role-title"><i className="dot" data-color={role.color} /> {role.name} {(!role.admin || admin) && <IconButton label={tr('Название и цвет')} onClick={() => setDialog('name')}><Pencil size={16} /></IconButton>}</h1>
          <p className="hint">{[role.about, role.people.length ? count(role.people.length, PEOPLE_WORD) : tr('Пока никому не выдана')].filter(Boolean).join('. ')}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => setDialog('preview')}><Eye size={16} /> {tr('Посмотреть глазами роли')}</button>
          {!role.admin && <button type="button" className="btn" onClick={() => setDialog('copy')}><Copy size={15} /> {tr('Создать копию')}</button>}
          {!role.admin && <button type="button" className="btn" onClick={() => setDialog('delete')}><Trash2 size={15} /> {tr('Удалить')}</button>}
        </div>
      </header>

      <section className="role-words" aria-label={tr('Что сможет эта роль')}>
        <ul>{words.can.map((x) => <li key={x}>{x}</li>)}</ul>
        {words.cannot.length > 0 && <ul className="hint">{words.cannot.map((x) => <li key={x}>{x}</li>)}</ul>}
      </section>

      {role.admin ? <p className="hint">{tr('Права администратора не меняются. Чтобы человек мог меньше, выдайте ему другую роль.')}</p> : (
        <>
          <p className="hint">{tr('Каждая отметка ниже сохраняется сразу, отдельной кнопки нет.')}</p>
          <section className="rights-section">
            <h2>{tr('Приём на работу')}</h2>
            {admin && role.markable ? (
              <Toggle on={role.hireable} onChange={(on) => mark.mutate(on)}>{tr('Эту роль может выдать новому сотруднику любой, кто управляет сотрудниками, даже если его права уже. Администраторы получат уведомление')}</Toggle>
            ) : <p className="hint">{!role.markable ? tr('Роль даёт слишком много, поэтому выдаёт её администратор или тот, у кого есть все её права.') : role.hireable ? tr('Эту роль может выдать любой, кто управляет сотрудниками. Отметку ставит администратор.') : tr('Выдать её может администратор или тот, у кого есть все её права.')}</p>}
          </section>
          <section className="rights-section">
            <h2>{tr('Общие права')}</h2>
            <div className="cap-groups">
              {capGroups().map(([name, caps]) => (
                <div key={name}>
                  <h3>{name}</h3>
                  {caps.map((c) => {
                    const mine = can(me.access, c);
                    return (
                      <label key={c} className="toggle" title={mine ? undefined : tr('Нельзя выдать право, которого нет у вас')}>
                        <input type="checkbox" role="switch" checked={can(access, c)} disabled={!mine && !can(access, c)} onChange={(e) => put('cap', c, e.target.checked ? true : null)} />
                        <span>{CAPS[c]}</span>
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
          <LeadList role={role} put={put} />
          <CompaniesList role={role} put={put} />
          <section className="rights-section">
            <h2>{tr('Базы')}</h2>
            <p className="hint">{tr('«Свои» это строки, где сотрудник ответственный. «Своей команды» ещё и строки его команды, а у руководителя отдела всех вложенных.')}</p>
            <BasesTable role={role} objects={objects.data} put={put} />
            <div className="guard-mark">
              <Toggle on={!!role.watermark} onChange={(on) => sign.mutate(on)}>{tr('Водяной знак: имя сотрудника и время едва заметно поверх страниц баз')}</Toggle>
              <p className="hint">{tr('От фотографии экрана он не спасает, но показывает, кто снял.')}</p>
            </div>
          </section>
          <section className="rights-section">
            <h2>{tr('Процессы')}</h2>
            <p className="hint">{tr('Выполнять назначенные шаги можно без этих прав. Стрелка открывает отдельные процессы вида.')}</p>
            <ProcessTable role={role} objects={objects.data} put={put} />
          </section>
          <RoleTalk roleId={role.id} scope={inboxScope(access)} own={inboxScope(me.access)} onScope={(scope) => put('inbox', '*', scope === 'none' ? null : { scope })} />
          <section className="rights-section">
            <h2>{tr('Разделы меню')}</h2>
            <ViewList role={role} object="section" list={objects.data.sections} put={put} all={tr('Все разделы, включая новые')} />
          </section>
          <section className="rights-section">
            <h2>{tr('Отчёты')}</h2>
            <ViewList role={role} object="report" list={objects.data.reports} put={put} all={tr('Все отчёты, включая новые')} />
          </section>
          <section className="rights-section">
            <h2>{tr('Калькуляторы')}</h2>
            <ViewList role={role} object="calculator" list={objects.data.calculators} put={put} all={tr('Все калькуляторы, включая новые')} />
          </section>
        </>
      )}
      {role.people.length > 0 && <section className="rights-section"><h2>{tr('У кого эта роль')}</h2><p className="pills">{role.people.map((p) => <Link key={p.id} href={`/people?user=${p.id}`} className="person-link"><Pill color={role.color}>{p.name}</Pill></Link>)}</p></section>}
      {dialog === 'name' && <RoleDialog role={role} onClose={close} />}
      {dialog === 'copy' && <RoleDialog copyFrom={role.id} onClose={close} />}
      {dialog === 'delete' && <DeleteDialog role={role} onClose={close} />}
      {dialog === 'preview' && <Preview role={role} objects={objects.data} onClose={close} />}
    </div>
  );
}
