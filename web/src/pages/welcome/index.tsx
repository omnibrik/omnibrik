// Мастер первого запуска: каждый шаг можно пропустить и вернуться к нему из «Настроек».
import { ArrowRight, Bot, Check, Copy, Database, ShieldCheck, Workflow, type LucideIcon } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import type { ProcessItem } from '@crm/shared/builder';
import type { Setup, SetupStep, TemplateInfo } from '@crm/shared/config/doc';
import { catalogName, currencyCatalog } from '@crm/shared/currencies';
import { mark, tr } from '@crm/shared/i18n';
import { ownZone } from '@crm/shared/zone';
import { api, useGet, useSend } from '../../app/api';
import { BrandSettings } from '../../app/BrandSettings';
import { useDirectory, useIsAdmin } from '../../app/session';
import { ZonePicker } from '../../app/ZonePicker';
import { currencyOptions, matchCurrencies } from '../../ui/fields';
import { Empty, Loading, PageHead, Picker, Radios } from '../../ui/kit';
import { PEOPLE, type UsersReply } from '../people/data';
import { useLead } from '../people/Lead';
import type { Workdays } from '../settings/General';
import { PlanView } from '../settings/config/PlanView';
import { Contents } from '../settings/config/Templates';
import { copy } from '../tasks/parts';
import './welcome.css';

const STEPS: { key: SetupStep; name: string; about: string }[] = [
  { key: 'brand', name: mark('Название и логотип'), about: mark('Их видно на экране входа, в меню и во вкладке браузера') },
  { key: 'currency', name: mark('Валюта и часовой пояс'), about: mark('В этой валюте считаются итоги, по этим часам приходят напоминания и считаются сроки') },
  { key: 'template', name: mark('Чем занимаетесь'), about: mark('Подберём готовые роли, базы и процессы. Потом всё можно изменить') },
  { key: 'people', name: mark('Первые люди'), about: mark('Создайте вход тем, кто начнёт работать вместе с вами') },
];

/** Включённые валюты и весь каталог: выбранная из каталога включится сама. */
const everyCurrency = (own: { code: string; name: string }[]) => currencyOptions([...own, ...currencyCatalog().filter((c) => !own.some((x) => x.code === c.code)).map((c) => ({ code: c.code, name: catalogName(c.code) }))]);

/** first: шаг ещё не проходили. Сервер часто стоит в другом поясе, поэтому сначала предлагаем часы этого компьютера. */
function Currency({ first, next }: { first: boolean; next: () => void }) {
  const d = useDirectory();
  const { data } = useGet<{ workdays: Workdays }>('/settings');
  const [code, setCode] = useState(d.currency);
  const [picked, setPicked] = useState<string | null>(null);
  const saved = data?.workdays.timezone ?? ownZone();
  const zone = picked ?? (first ? ownZone() : saved);
  const save = useSend(async () => {
    if (code !== d.currency) await api.put('/finance/main', { currency: code });
    if (data && zone !== saved) await api.put('/settings', { workdays: { ...data.workdays, timezone: zone } });
  }, { refresh: ['/directory', '/finance', '/rates', '/settings'], onDone: next });
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <div className="input-field">
        <span>{tr('Валюта')}</span>
        <Picker label={tr('Валюта')} value={code ? [code] : []} onChange={([v]) => setCode(v ?? null)} options={everyCurrency(d.currencies)} match={matchCurrencies} />
        <small className="hint">{tr('Выбирайте внимательно: после первых операций и начислений основную валюту уже не сменить. Искать можно по названию, стране и коду. Курсы остальных валют начнут обновляться сами.')}</small>
      </div>
      <div className="input-field"><span>{tr('Часовой пояс')}</span><ZonePicker value={zone} saved={saved} onChange={setPicked} /></div>
      <button className="btn primary" disabled={!code || !data || save.isPending}>{tr('Дальше')}</button>
    </form>
  );
}

/** Ответ на вопрос «чем занимаетесь» указывает на готовый шаблон. */
const WORK: { id: string; label: string }[] = [
  { id: 'testing-sales', label: mark('Проверяем сервисы, продаём цифровые товары, есть несколько команд') },
  { id: 'p2p', label: mark('Меняем валюту, проводим P2P-сделки') },
  { id: 'exchange', label: mark('Продаём валюту покупателям, сначала проверяем счета для оплаты') },
  { id: 'shop', label: mark('Продаём товары и доставляем заказы') },
  { id: 'workshop', label: mark('Чиним, сдаём напрокат, принимаем по записи') },
  { id: 'agency', label: mark('Ведём клиентов и проекты') },
  { id: 'solo', label: mark('Работаю один, нужны дела и учёт денег') },
  { id: 'empty', label: mark('Другое, соберу сам') },
];
function Template({ next }: { next: () => void }) {
  const { data, error } = useGet<TemplateInfo[]>('/config/templates');
  const [id, setId] = useState('');
  const [comparing, setComparing] = useState(false);
  if (error) return <Empty title={tr('Шаблоны не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const own = data.filter((t) => !t.builtin);
  const template = data.find((t) => t.id === id);
  if (comparing && template) {
    return <PlanView target={{ templateId: template.id }} action={tr('Поставить шаблон')} onCancel={() => setComparing(false)} onApplied={next} />;
  }
  return (
    <div className="form">
      <Radios label={tr('Чем занимаетесь')} value={id} onChange={setId} options={[...WORK.filter((w) => data.some((t) => t.id === w.id)).map((w) => ({ value: w.id, label: tr(w.label) })), ...own.map((t) => ({ value: t.id, label: t.name, hint: t.about }))]} />
      {template && (
        <section className="welcome-inside" aria-live="polite">
          <h3>{tr('Что внутри: «{name}»', { name: template.name })}</h3>
          <p className="hint">{template.about}</p>
          <Contents template={template} />
        </section>
      )}
      <button type="button" className="btn primary" disabled={!template} onClick={() => setComparing(true)}>{tr('Посмотреть и поставить')}</button>
    </div>
  );
}

interface Made {
  name: string;
  login: string;
  password: string;
}
function People({ next }: { next: () => void }) {
  const d = useDirectory();
  const { data } = useGet<UsersReply>('/users');
  const empty = { name: '', roleIds: [] as string[], teamId: null as string | null };
  const [f, setF] = useState(empty);
  const [made, setMade] = useState<Made[]>([]);
  const lead = useLead(f);
  const create = useSend(() => api.post<{ login: string; password: string }>('/users', { ...f, lead: lead.on }), { refresh: PEOPLE, onDone: (r) => { setMade([...made, { name: f.name, ...r }]); setF(empty); lead.reset(); } });
  const error = (k: string) => create.error?.fields[k] && <small className="form-error" role="alert">{create.error.fields[k]}</small>;
  if (!data) return <Loading />;
  // Каждому свой кусок с адресом: его можно переслать целиком.
  const all = made.map((m) => `${m.name}\n${tr('Адрес: {origin}\nЛогин: {login}\nВременный пароль: {password}', { origin: location.origin, login: m.login, password: m.password })}`).join('\n\n');
  const roles = d.roles.filter((r) => data.roles[r.id] === null);
  return (
    <div className="form">
      {roles.length < 2 && <p className="hint">{tr('Пока в системе одна роль, администратор: у неё полный доступ ко всему. Чтобы дать людям меньше, сначала создайте роли, а сюда вернитесь позже.')} <Link href="/people/roles" className="link">{tr('Создать роли')}</Link></p>}
      <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!create.isPending) create.mutate(); }}>
        <label className="input-field"><span>{tr('Имя')}</span><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />{error('name')}</label>
        <div className="input-field"><span>{tr('Роли')}</span><Picker multiple label={tr('Роли')} value={f.roleIds} onChange={(roleIds) => setF({ ...f, roleIds })} options={roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} />{error('roleIds')}</div>
        {d.teams.length > 0 && <div className="input-field"><span>{tr('Команда')}</span><Picker label={tr('Команда')} placeholder={tr('Без команды')} value={f.teamId ? [f.teamId] : []} onChange={([v]) => setF({ ...f, teamId: v ?? null })} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} />{error('teamId')}</div>}
        {lead.field}
        <button className={made.length ? 'btn' : 'btn primary'} disabled={!f.name.trim() || !f.roleIds.length || create.isPending}>{tr('Создать вход')}</button>
      </form>
      {made.length > 0 && (
        <section className="welcome-inside">
          <h3>{tr('Передайте людям вход')}</h3>
          <p className="hint">{tr('Временный пароль виден только сейчас. При первом входе система попросит его сменить.')}</p>
          <ul className="welcome-made">{made.map((m) => <li key={m.login}><b>{m.name}</b><span>{tr('логин')} <code>{m.login}</code></span><span>{tr('пароль')} <code>{m.password}</code></span></li>)}</ul>
          <button type="button" className="btn" onClick={() => void copy(all)}><Copy size={15} aria-hidden="true" /> {tr('Скопировать всё')}</button>
        </section>
      )}
      {made.length > 0 && <button type="button" className="btn primary" onClick={next}>{tr('Готово')}</button>}
    </div>
  );
}

/** Пустая система встречает пустыми страницами, поэтому говорим, с чего начать и в каком порядке. */
const NEXT: { to: string; icon: LucideIcon; name: string; about: string }[] = [
  { to: '/people/roles', icon: ShieldCheck, name: mark('Роли'), about: mark('Кто у вас работает и что каждому открыто') },
  { to: '/bases', icon: Database, name: mark('Базы'), about: mark('Таблицы компании: клиенты, товары, заказы') },
  { to: '/processes', icon: Workflow, name: mark('Процессы'), about: mark('Порядок работы: кто что делает и что происходит само') },
  { to: '/settings/agents', icon: Bot, name: mark('ИИ-агент'), about: mark('Опишите дело словами, и он соберёт роли, базы и процессы за вас') },
];

/** Процессы набора встают черновиками, если их не велели включить сразу. Без этой строки «Всё готово» обещало бы лишнее: у сотрудников пусто. */
function Sleeping() {
  const { data } = useGet<ProcessItem[]>('/processes');
  const names = (data ?? []).filter((p) => p.published === null && !p.isBlock).map((p) => p.name);
  if (!names.length) return null;
  return <p className="hint" role="status">{tr('Ещё не включены: {names}. Сотрудники их не видят. Откройте каждый в «Процессах» и нажмите «Опубликовать».', { names: names.join(', ') })}</p>;
}

export default function Welcome() {
  const admin = useIsAdmin();
  const { data: setup, error } = useGet<Setup>(admin ? '/config/setup' : null);
  const [picked, setPicked] = useState<SetupStep | 'finish' | null>(null);
  const [, go] = useLocation();
  const save = useSend((patch: Partial<Setup>) => api.put<Setup>('/config/setup', patch), { refresh: ['/config/setup'] });
  if (!admin) return <Empty title={tr('Первую настройку делает администратор')} />;
  if (error) return <Empty title={tr('Настройка не загрузилась')} text={error.message} />;
  if (!setup) return <Loading />;

  const open = STEPS.find((s) => !setup.done.includes(s.key) && !setup.skipped.includes(s.key)) ?? STEPS.find((s) => !setup.done.includes(s.key));
  const at = picked ?? open?.key ?? 'finish';
  const step = STEPS.find((s) => s.key === at);
  const pass = (key: SetupStep, how: 'done' | 'skipped') => {
    const without = (list: SetupStep[]) => list.filter((k) => k !== key);
    // Пропустить уже сделанный шаг значит просто пройти дальше.
    if (how === 'done' || !setup.done.includes(key)) save.mutate({ done: how === 'done' ? [...without(setup.done), key] : without(setup.done), skipped: how === 'skipped' ? [...without(setup.skipped), key] : without(setup.skipped) });
    setPicked(STEPS[STEPS.findIndex((s) => s.key === key) + 1]?.key ?? 'finish');
  };
  const leave = async (to = '/') => {
    // Сначала запись, потом переход: иначе главная снова отправит сюда.
    await save.mutateAsync({ fresh: false, skipped: STEPS.map((s) => s.key).filter((k) => !setup.done.includes(k)) });
    go(to);
  };
  const body: Record<SetupStep, ReactNode> = {
    brand: <div className="form"><BrandSettings first /><button type="button" className="btn primary" onClick={() => pass('brand', 'done')}>{tr('Дальше')}</button></div>,
    currency: <Currency first={!setup.done.includes('currency')} next={() => pass('currency', 'done')} />,
    template: <Template next={() => pass('template', 'done')} />,
    people: <People next={() => pass('people', 'done')} />,
  };
  const left = STEPS.filter((s) => !setup.done.includes(s.key));
  return (
    <div className="page welcome">
      <PageHead title={tr('Настроим систему под вас')} about={tr('Четыре шага, любой можно пропустить и сделать позже')} actions={at !== 'finish' && <button type="button" className="btn" disabled={save.isPending} onClick={() => void leave()}>{tr('Закончить позже')}</button>} />
      <div className="welcome-grid">
        <ol className="welcome-steps">
          {STEPS.map((s, i) => (
            <li key={s.key}>
              <button type="button" aria-current={at === s.key ? 'step' : undefined} onClick={() => setPicked(s.key)}>
                <span className="welcome-n" data-done={setup.done.includes(s.key) || undefined}>{setup.done.includes(s.key) ? <Check size={14} aria-label={tr('Сделано')} /> : i + 1}</span>
                <span>{tr(s.name)}{setup.skipped.includes(s.key) && <small>{tr('Отложено')}</small>}</span>
              </button>
            </li>
          ))}
        </ol>
        <section className="welcome-body">
          {step ? (
            <>
              <header><h2>{tr(step.name)}</h2><p className="hint">{tr(step.about)}</p></header>
              {body[step.key]}
              <button type="button" className="link welcome-skip" onClick={() => pass(step.key, 'skipped')}>{tr('Пропустить этот шаг')}</button>
            </>
          ) : (
            <>
              <header>
                <h2>{left.length ? tr('Остальное можно сделать позже') : tr('Всё готово')}</h2>
                <p className="hint">{left.length ? tr('Отложено: {names}. Вернуться сюда можно из «Настроек», вкладка «Перенос и история».', { names: left.map((s) => tr(s.name)).join(', ') }) : tr('Система настроена. Роли, базы и процессы можно менять в любой момент.')}</p>
                <Sleeping />
              </header>
              <section className="welcome-next" aria-label={tr('С чего начать')}>
                <h3>{tr('С чего начать')}</h3>
                <ul>{NEXT.map(({ to, icon: I, name, about }) => <li key={to}><button type="button" disabled={save.isPending} onClick={() => void leave(to)}><I size={18} aria-hidden="true" /><span><b>{tr(name)}</b><small>{tr(about)}</small></span><ArrowRight size={16} aria-hidden="true" /></button></li>)}</ul>
              </section>
              <button type="button" className="btn primary" disabled={save.isPending} onClick={() => void leave()}>{tr('Начать работу')} <ArrowRight size={16} /></button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
