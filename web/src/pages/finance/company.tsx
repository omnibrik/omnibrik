// Свои компании: выбор на всех экранах финансов, справочник с реквизитами и кто кому платит. Пока компания одна, выбора нет.
import { Archive, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { mark, tr } from '@crm/shared/i18n';
import type { FieldDef, RowData } from '@crm/shared/fields';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FieldsForm } from '../../ui/fields';
import { Dialog, IconButton, Pill, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { addMonths, BOOKS, capital, FIN, monthName, thisMonth, useRights } from './data';
import { Labeled, Pick } from './parts';

const KEY = 'crm-finance-company';
let chosen = localStorage.getItem(KEY);
const watchers = new Set<() => void>();
export function chooseCompany(id: string | null): void {
  chosen = id;
  if (id) localStorage.setItem(KEY, id);
  else localStorage.removeItem(KEY);
  watchers.forEach((f) => f());
}
/** company null: все открытые компании вместе. */
export function useCompany() {
  const list = useDirectory().companies ?? [];
  const id = useSyncExternalStore((f) => { watchers.add(f); return () => void watchers.delete(f); }, () => chosen);
  const many = list.length > 1;
  return { list, many, company: many && list.some((c) => c.id === id) ? id : null, name: (x: string | null | undefined) => list.find((c) => c.id === x)?.name };
}
export function CompanyPick() {
  const { list, many, company } = useCompany();
  if (!many) return null;
  return <div className="company-bar"><Select label={tr('Компания')} value={company ?? 'all'} onChange={(v) => chooseCompany(v === 'all' ? null : v)} options={[{ value: 'all', label: tr('Все компании') }, ...list.map((c) => ({ value: c.id, label: c.name }))]} /></div>;
}

// ——— Справочник ———

interface Company { id: string; name: string; main: boolean; data: RowData; payAccountId: string | null; accounts: number; people: number; archived: boolean }
interface Reply { fields: FieldDef[]; mayAdd: boolean; companies: Company[] }
const TYPES: { value: string; label: string }[] = [
  { value: 'text', label: mark('Строка⟨текста⟩') }, { value: 'long', label: mark('Текст') }, { value: 'number', label: mark('Число') }, { value: 'date', label: mark('Дата') }, { value: 'phone', label: mark('Телефон') }, { value: 'email', label: mark('Почта') }, { value: 'url', label: mark('Ссылка') },
];

function CompanyDialog({ company, reply, onClose }: { company: Company | null; reply: Reply; onClose: () => void }) {
  const d = useDirectory();
  const [name, setName] = useState(company?.name ?? '');
  const [data, setData] = useState<RowData>(company?.data ?? {});
  const [account, setAccount] = useState(company?.payAccountId ?? null);
  const [main, setMain] = useState(false);
  const accounts = company ? d.accounts.filter((a) => a.companyId === company.id) : [];
  const save = useSend(() => {
    const body = { name, data, ...(main ? { main: true } : {}) };
    return company ? api.patch(`/finance/companies/${company.id}`, { ...body, payAccountId: account }) : api.post('/finance/companies', body);
  }, { refresh: BOOKS, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={company ? tr('Наша компания') : tr('Новая компания')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus={!company} value={name} onChange={(x) => setName(x.target.value)} /></Labeled>
        <FieldsForm fields={reply.fields} values={data} onChange={setData} errors={e} />
        {company && reply.companies.length > 1 && (
          <Labeled name={tr('Счёт для зарплаты')} error={e.payAccountId} hint={tr('С него платят людям этой компании, когда процесс указывает счёт другой')}>
            <Pick label={tr('Счёт для зарплаты')} value={account} onChange={setAccount} options={accounts.map((a) => ({ id: a.id, name: a.name, hint: a.currency }))} />
          </Labeled>
        )}
        {reply.mayAdd && !company?.main && <Toggle on={main} onChange={setMain}>{tr('Сделать основной. К ней относится всё, где компания не указана, и её реквизиты попадают в документы')}</Toggle>}
        <div className="dialog-actions"><button className="btn primary" disabled={!name.trim() || save.isPending}>{company ? tr('Сохранить') : tr('Добавить компанию')}</button></div>
      </form>
    </Dialog>
  );
}

function FieldsDialog({ fields, onClose }: { fields: FieldDef[]; onClose: () => void }) {
  const [list, setList] = useState(fields);
  const set = (i: number, patch: Partial<FieldDef>) => setList(list.map((f, k) => (k === i ? { ...f, ...patch } : f)));
  const free = () => {
    let n = list.length + 1;
    while (list.some((f) => f.id === `field_${n}`) || fields.some((f) => f.id === `field_${n}`)) n++;
    return `field_${n}`;
  };
  const save = useSend(() => api.put('/finance/company-fields', { fields: list.map(({ id, name, type }) => ({ id, name, type })) }), { refresh: BOOKS, done: tr('Сохранено'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Какие реквизиты ведём')} about={tr('Одни и те же поля у всех своих компаний. Процессы и документы подставляют их сами.')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <div className="req-list">
          {list.map((f, i) => (
            <div key={f.id} className="req-row">
              <input className="input" aria-label={tr('Название реквизита')} value={f.name} autoFocus={!f.name} onChange={(x) => set(i, { name: x.target.value })} />
              <Select label={tr('Тип реквизита')} value={f.type} onChange={(type) => set(i, { type: type as FieldDef['type'] })} options={TYPES.map((t) => ({ ...t, label: tr(t.label) }))} />
              <IconButton label={tr('Убрать: {name}', { name: f.name || tr('без названия') })} onClick={() => setList(list.filter((_, k) => k !== i))}><X size={16} /></IconButton>
            </div>
          ))}
        </div>
        <button type="button" className="btn small" onClick={() => setList([...list, { id: free(), name: '', type: 'text' }])}><Plus size={15} /> {tr('Добавить реквизит')}</button>
        <p className="hint">{tr('Убранный реквизит перестаёт печататься. Его значения сохранятся.')}</p>
        <div className="dialog-actions"><button className="btn primary" disabled={list.some((f) => !f.name.trim()) || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

export function Companies({ archived }: { archived: boolean }) {
  const { data } = useGet<Reply>('/finance/companies');
  const [edit, setEdit] = useState<Company | 'new' | 'fields' | null>(null);
  const act = useSend(({ id, to }: { id: string; to: 'archive' | 'restore' }) => api.post(`/finance/companies/${id}/${to}`), { refresh: BOOKS, onDone: (_, x) => (x.to === 'archive' ? say(tr('Компания в архиве'), () => act.mutate({ id: x.id, to: 'restore' })) : undefined) });
  if (!data) return null;
  const many = data.companies.length > 1;
  const about = (c: Company) => [
    many && c.main && tr('Основная'), tr('{n} {n|счёт|счёта|счетов}', { n: c.accounts }), many && c.people > 0 && tr('платит {n} {n|человеку|людям|людям}', { n: c.people }),
    ...data.fields.slice(0, 2).map((f) => c.data[f.id] && `${f.name}: ${String(c.data[f.id])}`),
  ].filter(Boolean).join(' · ');
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{tr('Наши компании')}</h2><span className="row-tools">
        {data.mayAdd && <button type="button" className="btn small" onClick={() => setEdit('fields')}>{tr('Реквизиты')}</button>}
        {data.mayAdd && <button type="button" className="btn small" onClick={() => setEdit('new')}><Plus size={15} /> {tr('Добавить компанию')}</button>}
      </span></div>
      <p className="hint">{many ? tr('Счёт принадлежит одной из компаний, поэтому отчёты, бюджет и ведомости есть у каждой. Перевод между своими компаниями это не доход и не расход.') : tr('Если у вас несколько юрлиц, добавьте их: у каждого будут свои счета, отчёты и ведомости.')}</p>
      <div className="panel">
        {data.companies.filter((c) => archived || !c.archived).map((c) => (
          <div key={c.id} className="plain-row" data-off={c.archived || undefined}>
            <span><b>{c.name}</b><small>{about(c)}</small></span>
            <span className="row-tools">
              {c.archived ? <IconButton label={tr('Вернуть: {name}', { name: c.name })} onClick={() => act.mutate({ id: c.id, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                <IconButton label={tr('Изменить: {name}', { name: c.name })} onClick={() => setEdit(c)}><Pencil size={16} /></IconButton>
                {!c.main && data.mayAdd && <IconButton label={tr('В архив: {name}', { name: c.name })} onClick={() => act.mutate({ id: c.id, to: 'archive' })}><Archive size={16} /></IconButton>}
              </>}
            </span>
          </div>
        ))}
      </div>
      {edit === 'fields' && <FieldsDialog fields={data.fields} onClose={() => setEdit(null)} />}
      {edit && edit !== 'fields' && <CompanyDialog company={edit === 'new' ? null : edit} reply={data} onClose={() => setEdit(null)} />}
    </section>
  );
}

// ——— Кто кому платит ———

interface Payer { userId: string; name: string; companyId: string; next: { companyId: string; from: string } | null }
function PayerDialog({ person, onClose }: { person: Payer; onClose: () => void }) {
  const { list } = useCompany();
  const [companyId, setCompany] = useState<string | null>(null);
  const [from, setFrom] = useState(thisMonth());
  const save = useSend(() => api.post('/finance/pay-companies', { userId: person.userId, companyId, from }), { refresh: FIN, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('{name}: кто платит', { name: person.name })} about={tr('Ставка и начисления с выбранного месяца попадут в ведомость этой компании.')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Компания')} error={e.companyId}><Select label={tr('Компания')} value={companyId} onChange={setCompany} options={list.map((c) => ({ value: c.id, label: c.name }))} /></Labeled>
        <Labeled name={tr('С какого месяца')} error={e.from}><Select label={tr('С какого месяца')} value={from} onChange={setFrom} options={Array.from({ length: 8 }, (_, i) => addMonths(thisMonth(), i - 5)).map((m) => ({ value: m, label: capital(monthName(m)) }))} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!companyId || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}
export function PayCompanies() {
  const { list, many, company, name } = useCompany();
  const { has } = useRights();
  const { data } = useGet<Payer[]>(many ? '/finance/pay-companies' : null);
  const [edit, setEdit] = useState<Payer | null>(null);
  if (!many || !data) return null;
  const shown = data.filter((p) => !company || p.companyId === company);
  return (
    <section className="fin-section">
      <h2>{tr('Какая компания платит')}</h2>
      <p className="hint">{list.map((c) => `${c.name}: ${data.filter((p) => p.companyId === c.id).length}`).join(', ')}. {tr('Кому компания не указана, платит основная.')}</p>
      <details className="panel people-list">
        <summary>{tr('Показать {n} {n|человека|человек|человек}', { n: shown.length })}</summary>
        {shown.map((p) => (
          <div key={p.userId} className="plain-row">
            <span><b>{p.name}</b>{p.next && <small>{tr('с {month}: {company}', { month: monthName(p.next.from), company: name(p.next.companyId) ?? '' })}</small>}</span>
            <Pill>{name(p.companyId) ?? ''}</Pill>
            {has('payroll_prepare') && <IconButton label={tr('Изменить: {name}', { name: p.name })} onClick={() => setEdit(p)}><Pencil size={16} /></IconButton>}
          </div>
        ))}
      </details>
      {edit && <PayerDialog person={edit} onClose={() => setEdit(null)} />}
    </section>
  );
}
