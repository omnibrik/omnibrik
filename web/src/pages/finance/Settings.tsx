import { Archive, Lock, LockOpen, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { catalogName, currencyCatalog } from '@crm/shared/currencies';
import { locale, tr } from '@crm/shared/i18n';
import { currencyList, mainCurrency, toMajor } from '@crm/shared/money';
import { count } from '@crm/shared/plural';
import { api, useGet, useSend } from '../../app/api';
import { currencyOptions, matchCurrencies } from '../../ui/fields';
import { ChoiceGroupList } from '../settings/Choices';
import { ConfirmButton, Dialog, Empty, IconButton, Loading, Picker, Radios, Segmented, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { ACCOUNT_KIND, BOOKS, capital, monthName, thisMonth, useAccounts, useRights, whenText, type Account, type Category, type MonthRow, type PayRules, type Project } from './data';
import { AdvanceRule } from './Advances';
import { Companies, useCompany } from './company';
import { CurrencySection } from './Currencies';
import { Deductions } from './Deductions';
import { AmountInput, CurrencyPick, Head, Labeled, Pick, Sum } from './parts';
import { PaySchemes } from './PaySchemes';

/** Основной может стать любая валюта каталога: она включится сама. */
export function MainCurrencyPick({ value, onChange, placeholder }: { value: string | null; onChange: (code: string) => void; placeholder?: string }) {
  const own = currencyList();
  return <Picker required label={tr('Основная валюта')} placeholder={placeholder} value={value ? [value] : []} onChange={([v]) => v && onChange(v)} match={matchCurrencies}
    options={currencyOptions([...own, ...currencyCatalog().filter((c) => !own.some((x) => x.code === c.code)).map((c) => ({ code: c.code, name: catalogName(c.code) }))])} />;
}

export function AccountDialog({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const { list, many, company } = useCompany();
  const [companyId, setCompany] = useState<string | null>(account?.companyId ?? company ?? list[0]?.id ?? null);
  const [name, setName] = useState(account?.name ?? '');
  const [kind, setKind] = useState<Account['kind']>(account?.kind ?? 'bank');
  const [currency, setCurrency] = useState(account?.currency ?? mainCurrency() ?? 'USD');
  const was = account?.opening ? toMajor(account.opening, account.currency).toLocaleString(locale(), { maximumFractionDigits: 8 }) : '';
  const [opening, setOpening] = useState(was);
  const hidden = !!account && account.opening === null;
  const save = useSend(() => {
    const body = { name, kind, currency, ...(many && companyId ? { companyId } : {}), ...(hidden || (account && opening === was && currency === account.currency) ? {} : { opening: opening.trim() || '0' }) };
    return account ? api.patch(`/finance/accounts/${account.id}`, body) : api.post('/finance/accounts', body);
  }, { refresh: BOOKS, done: account ? tr('Сохранено') : tr('Счёт создан'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={account ? tr('Счёт') : tr('Новый счёт')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus value={name} onChange={(x) => setName(x.target.value)} /></Labeled>
        {many && <Labeled name={tr('Чей это счёт')} error={e.companyId} hint={account?.operations ? tr('По счёту уже есть операции, поэтому компания не меняется') : undefined}>{account?.operations ? <span className="locked">{list.find((c) => c.id === companyId)?.name}</span> : <Select label={tr('Чей это счёт')} value={companyId} onChange={setCompany} options={list.map((c) => ({ value: c.id, label: c.name }))} />}</Labeled>}
        <Segmented label={tr('Вид счёта')} value={kind} onChange={setKind} options={Object.entries(ACCOUNT_KIND).map(([value, label]) => ({ value: value as Account['kind'], label }))} />
        <Labeled name={tr('Валюта')} error={e.currency} hint={account?.operations ? tr('По счёту уже есть операции, поэтому валюта не меняется') : undefined}>
          {account?.operations ? <span className="locked">{currency}</span> : <CurrencyPick value={currency} onChange={setCurrency} />}
        </Labeled>
        {!hidden && <Labeled name={tr('Остаток на начало учёта')} error={e.opening} hint={tr('Сколько денег на счёте до первой операции в системе')}><AmountInput label={tr('Остаток на начало учёта')} value={opening} onChange={setOpening} code={currency} invalid={!!e.opening} /></Labeled>}
        <div className="dialog-actions"><button className="btn primary" disabled={!name.trim() || save.isPending}>{account ? tr('Сохранить') : tr('Создать счёт')}</button></div>
      </form>
    </Dialog>
  );
}

function CategoryDialog({ category, list, kind, onClose }: { category: Category | null; list: Category[]; kind: Category['kind']; onClose: () => void }) {
  const [name, setName] = useState(category?.name ?? '');
  const [parentId, setParent] = useState(category?.parentId ?? null);
  const save = useSend(() => (category ? api.patch(`/finance/categories/${category.id}`, { name, parentId }) : api.post('/finance/categories', { name, kind, parentId })), { refresh: BOOKS, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={category ? tr('Статья') : kind === 'income' ? tr('Новая статья доходов') : tr('Новая статья расходов')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus value={name} onChange={(x) => setName(x.target.value)} /></Labeled>
        <Labeled name={tr('Входит в статью')} error={e.parentId}><Pick label={tr('Входит в статью')} placeholder={tr('Сама по себе')} value={parentId} onChange={setParent} options={list.filter((c) => c.kind === kind && !c.archived && !c.parentId && c.id !== category?.id)} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!name.trim() || save.isPending}>{category ? tr('Сохранить') : tr('Создать статью')}</button></div>
      </form>
    </Dialog>
  );
}
function ProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const [name, setName] = useState(project?.name ?? '');
  const save = useSend(() => (project ? api.patch(`/finance/projects/${project.id}`, { name }) : api.post('/finance/projects', { name })), { refresh: BOOKS, done: tr('Сохранено'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={project ? tr('Проект') : tr('Новый проект')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={save.error?.fields.name}><input className="input" aria-label={tr('Название')} autoFocus value={name} onChange={(x) => setName(x.target.value)} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!name.trim() || save.isPending}>{project ? tr('Сохранить') : tr('Создать проект')}</button></div>
      </form>
    </Dialog>
  );
}
function Section({ title, about, action, children }: { title: string; about?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{title}</h2>{action}</div>
      {about && <p className="hint">{about}</p>}
      <div className="panel">{children}</div>
    </section>
  );
}

type Edit = { kind: 'account'; v: Account | null } | { kind: 'category'; v: Category | null; type: Category['kind'] } | { kind: 'project'; v: Project | null };

function Books() {
  const accounts = useAccounts();
  const categories = useGet<Category[]>('/finance/categories');
  const projects = useGet<Project[]>('/finance/projects');
  const { many, name: companyName } = useCompany();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [archived, setArchived] = useState(false);
  const [main, setMain] = useState<string | null>(null);
  const act = useSend(({ url }: { url: string; back?: string }) => api.post(url), { refresh: BOOKS, onDone: (_, v) => (v.back ? say(tr('Убрано в архив'), () => act.mutate({ url: v.back! })) : say(tr('Возвращено из архива'))) });
  const change = useSend(() => api.put('/finance/main', { currency: main }), { refresh: BOOKS, done: tr('Основная валюта выбрана'), onDone: () => setMain(null) });
  const error = accounts.error ?? categories.error ?? projects.error;
  if (error) return <Empty title={tr('Настройки не загрузились')} text={error.message} />;
  if (!accounts.data || !categories.data || !projects.data) return <Loading />;
  const tools = (path: string, off: boolean, name: string, open: () => void, fixed?: boolean) => (
    <span className="row-tools">
      {off ? <IconButton label={tr('Вернуть: {name}', { name })} onClick={() => act.mutate({ url: `${path}/restore` })}><RotateCcw size={16} /></IconButton> : <>
        <IconButton label={tr('Изменить: {name}', { name })} onClick={open}><Pencil size={16} /></IconButton>
        {!fixed && <IconButton label={tr('В архив: {name}', { name })} onClick={() => act.mutate({ url: `${path}/archive`, back: `${path}/restore` })}><Archive size={16} /></IconButton>}
      </>}
    </span>
  );
  const add = (text: string, onClick: () => void) => <button type="button" className="btn small" onClick={onClick}><Plus size={15} /> {text}</button>;
  const shown = <T extends { archived: boolean }>(list: T[]) => list.filter((x) => archived || !x.archived);
  const cur = mainCurrency();
  return (
    <>
      <Toggle on={archived} onChange={setArchived}>{tr('Показать архив')}</Toggle>
      <Section title={tr('Счета')} action={add(tr('Добавить счёт'), () => setEdit({ kind: 'account', v: null }))}>
        {shown(accounts.data).map((a) => (
          <div key={a.id} className="plain-row" data-off={a.archived || undefined}><span><b>{a.name}</b><small>{many && `${companyName(a.companyId) ?? tr('Компания в архиве')}, `}{ACCOUNT_KIND[a.kind]}, {a.currency}, {count(a.operations, ['операция', 'операции', 'операций'])}</small></span>{a.balance !== null && <Sum v={a.balance} c={a.currency} />}{tools(`/finance/accounts/${a.id}`, a.archived, a.name, () => setEdit({ kind: 'account', v: a }))}</div>
        ))}
      </Section>
      {(['income', 'expense'] as const).map((kind) => {
        const list = shown(categories.data!).filter((c) => c.kind === kind);
        const top = list.filter((c) => !list.some((p) => p.id === c.parentId));
        return (
          <Section key={kind} title={kind === 'income' ? tr('Статьи доходов') : tr('Статьи расходов')} action={add(tr('Добавить статью⟨учёта⟩'), () => setEdit({ kind: 'category', v: null, type: kind }))}>
            {top.flatMap((c) => [c, ...list.filter((x) => x.parentId === c.id)]).map((c) => (
              <div key={c.id} className="plain-row" data-off={c.archived || undefined} data-nested={!!c.parentId || undefined}><span><b>{c.name}</b>{c.key === 'salary' && <small>{tr('Сюда записываются выплаты зарплаты')}</small>}</span>{tools(`/finance/categories/${c.id}`, c.archived, c.name, () => setEdit({ kind: 'category', v: c, type: kind }), c.key === 'salary')}</div>
            ))}
          </Section>
        );
      })}
      <Section title={tr('Проекты')} action={add(tr('Добавить проект'), () => setEdit({ kind: 'project', v: null }))}>
        {shown(projects.data).map((p) => <div key={p.id} className="plain-row" data-off={p.archived || undefined}><span><b>{p.name}</b></span>{tools(`/finance/projects/${p.id}`, p.archived, p.name, () => setEdit({ kind: 'project', v: p }))}</div>)}
        {!shown(projects.data).length && <p className="hint fin-pad">{tr('Проекты помогают увидеть, сколько приносит и стоит каждое направление. Пока их нет.')}</p>}
      </Section>
      <CurrencySection archived={archived} />
      <section className="fin-section">
        <h2>{tr('Основная валюта')}</h2>
        <p className="hint">{cur ? tr('В ней считаются общие итоги, бюджет и отчёты. Сменить её можно, пока в системе нет операций и начислений. Суммы, у которых валюта не указана, останутся теми же числами, но уже в новой валюте.') : tr('В ней считаются общие итоги, бюджет и отчёты. Выбрать её можно в любой момент: операции и закрытые заявки, которые уже есть, войдут в итоги.')}</p>
        <div className="row wrap">
          <div className="main-pick"><MainCurrencyPick value={main ?? cur} onChange={setMain} /></div>
          {main && main !== cur && <button type="button" className="btn primary" disabled={change.isPending} onClick={() => change.mutate()}>{tr('Выбрать {main}', { main })}</button>}
        </div>
      </section>
      <Companies archived={archived} />
      <Deductions archived={archived} />
      {edit?.kind === 'account' && <AccountDialog account={edit.v} onClose={() => setEdit(null)} />}
      {edit?.kind === 'category' && <CategoryDialog category={edit.v} kind={edit.type} list={categories.data} onClose={() => setEdit(null)} />}
      {edit?.kind === 'project' && <ProjectDialog project={edit.v} onClose={() => setEdit(null)} />}
    </>
  );
}

function FinalPay() {
  const { data } = useGet<PayRules>('/finance/payroll-settings');
  const save = useSend((finalPay: 'separate' | 'payroll') => api.put('/finance/payroll-settings', { finalPay }), { refresh: ['/finance'], done: tr('Сохранено') });
  if (!data) return null;
  return (
    <section className="fin-section">
      <h2>{tr('Последний месяц при увольнении')}</h2>
      <p className="hint">{tr('Действует на новые увольнения. Для тех, что уже оформляются, остаётся прежний порядок, поэтому дважды никому не заплатят.')}</p>
      <div className="final-pay">
        <Radios label={tr('Последний месяц при увольнении')} value={save.isPending ? save.variables : data.finalPay} onChange={(v) => save.mutate(v)} options={[
          { value: 'separate', label: tr('Отдельным расчётом'), hint: tr('Процесс «Увольнение» сам считает сумму по последний день, финансист проверяет, финдиректор утверждает. В ведомость человек не входит') },
          { value: 'payroll', label: tr('Вместе с зарплатной ведомостью'), hint: tr('Процесс не платит. Ведомость месяца возьмёт ставку за отработанные дни и начисления') },
        ]} />
      </div>
    </section>
  );
}

function Months() {
  const { close } = useRights();
  const { data, error } = useGet<MonthRow[]>('/finance/months');
  const act = useSend(({ month, to }: { month: string; to: 'close' | 'open' }) => api.post(`/finance/months/${month}/${to}`), { refresh: ['/finance'], done: tr('Готово') });
  if (error) return <Empty title={tr('Месяцы не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <Section title={tr('Закрытые месяцы')} about={tr('В закрытом месяце нельзя внести или отменить операцию. Открыть его обратно может только тот, у кого есть право закрывать, и это попадёт в журнал.')}>
      {data.map((m) => (
        <div key={m.month} className="plain-row">
          <span><b>{capital(monthName(m.month))}</b><small>{count(m.operations, ['операция', 'операции', 'операций'])}{m.closedAt && `. ${m.closedBy ? tr('Закрыт: {name}, {when}', { name: m.closedBy, when: whenText(m.closedAt) }) : tr('Закрыла система, {when}', { when: whenText(m.closedAt) })}`}</small></span>
          {close && (m.closedAt
            ? <button type="button" className="btn small" disabled={act.isPending} onClick={() => act.mutate({ month: m.month, to: 'open' })}><LockOpen size={15} /> {tr('Открыть')}</button>
            : <ConfirmButton className="btn small" title={tr('Закрыть {month}?', { month: monthName(m.month) })} text={m.month === thisMonth() ? tr('Этот месяц ещё идёт: сегодняшние операции внести не получится.') : tr('После этого операции за него не меняются.')} confirm={tr('Закрыть месяц')} onConfirm={() => act.mutate({ month: m.month, to: 'close' })}><Lock size={15} /> {tr('Закрыть')}</ConfirmButton>)}
        </div>
      ))}
    </Section>
  );
}

export function FinanceSettings() {
  const { settings } = useRights();
  return (
    <div className="page fin">
      <Head title={tr('Настройки финансов')} />
      {settings && <Books />}
      {settings && <PaySchemes />}
      {settings && <AdvanceRule />}
      {settings && <FinalPay />}
      <Months />
      <div className="fin-section"><ChoiceGroupList group="money" title={tr('Кто что может')} /></div>
    </div>
  );
}
