// Части личного кабинета: свои способы второго шага, контакты, пароль и устройства. Компоненты сами загружают данные, их можно вставить в любую страницу.
import { Fingerprint, Mail, MessageSquare, Phone, Send, Smartphone, type LucideIcon } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { count } from '@crm/shared/plural';
import { locale, tr } from '@crm/shared/i18n';
import { CONTACTS, WAYS, type ContactKind, type DeviceView, type MySignin, type WayAdded, type WayKind } from '@crm/shared/signin';
import { api, refresh, useGet, useSend } from '../../../app/api';
import { PasswordForm } from '../../../app/Login';
import { ConfirmButton, Dialog, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import '../../people/people.css';
import { createKey, keysWork, useStep } from './keys';
import { showCodes } from './ask';
import { CodeInput } from './SecondStep';
import './signin.css';

const ICON: Record<WayKind, LucideIcon> = { app: Smartphone, key: Fingerprint, sms: MessageSquare, email: Mail, telegram: Send };
const FRESH = ['/signin', '/me'];
const when = (x: string) => new Date(x).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const useMine = () => useGet<MySignin>('/signin/mine');

interface AppSetup {
  id: string;
  secret: string;
  uri: string;
  qr: string;
}
function AppDialog({ onAdded }: { onAdded: (r: WayAdded) => void }) {
  const [app, setApp] = useState<AppSetup | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const start = useStep(() => api.post<AppSetup>('/signin/ways/app'), setApp);
  const check = useStep((value: string) => api.post<WayAdded>(`/signin/ways/app/${app!.id}`, { code: value, name }), onAdded);
  if (!app) {
    return (
      <div className="form">
        <p>{tr('Понадобится приложение на телефоне: Google Authenticator, 1Password, Microsoft Authenticator или любое другое с одноразовыми кодами.')}</p>
        {start.error && <p className="form-error" role="alert">{start.error.message}</p>}
        <button type="button" className="btn primary wide" disabled={start.isPending} onClick={() => start.mutate()}>{tr('Приложение есть, продолжить')}</button>
      </div>
    );
  }
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); check.mutate(code); }}>
      <p>{tr('Откройте приложение, нажмите «Добавить» и наведите камеру на рисунок.')}</p>
      <img className="qr" alt={tr('QR-код для приложения')} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(app.qr)}`} />
      <details>
        <summary>{tr('Настраиваю с этого же телефона')}</summary>
        <p className="hint"><a href={app.uri}>{tr('Открыть в приложении')}</a> {tr('или введите ключ вручную:')}</p>
        <code className="secret-key">{app.secret.match(/.{1,4}/g)!.join(' ')}</code>
      </details>
      <label className="input-field"><span>{tr('Название')}</span><input className="input" maxLength={60} placeholder={tr('Например, рабочий телефон')} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <CodeInput label={tr('Код из приложения')} value={code} onChange={setCode} onFull={(v) => check.mutate(v)} error={check.error?.message} />
      <button className="btn primary wide" disabled={check.isPending || code.length < 6}>{tr('Проверить и включить')}</button>
    </form>
  );
}
function KeyDialog({ onAdded }: { onAdded: (r: WayAdded) => void }) {
  const [name, setName] = useState('');
  const add = useStep(async () => api.post<WayAdded>('/signin/ways/key', { key: await createKey(), name }), onAdded);
  if (!keysWork()) return <p>{tr('Этот браузер не умеет работать с ключами входа. Откройте систему в Chrome, Safari, Edge или Firefox последней версии.')}</p>;
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
      <p>{tr('Браузер предложит сохранить ключ в этом устройстве, в телефоне или на аппаратном ключе. Потом вход подтверждают лицом, пальцем или кодом блокировки.')}</p>
      <label className="input-field"><span>{tr('Название')}</span><input className="input" maxLength={60} placeholder={tr('Например, мой ноутбук')} value={name} onChange={(e) => setName(e.target.value)} /></label>
      {add.error && <p className="form-error" role="alert">{add.error.message}</p>}
      <button className="btn primary wide" disabled={add.isPending}>{add.isPending ? tr('Ждём подтверждения…') : tr('Создать ключ')}</button>
    </form>
  );
}
/** Подтверждение почты или телефона кодом. */
function ContactForm({ kind, onDone }: { kind: ContactKind; onDone: () => void }) {
  const [value, setValue] = useState('');
  const [code, setCode] = useState('');
  const [asked, setAsked] = useState(false);
  const send = useStep(() => api.post('/signin/contacts', { kind, value }), () => setAsked(true));
  const confirm = useStep((v: string) => api.post('/signin/contacts/confirm', { kind, code: v }), onDone);
  if (asked) {
    return (
      <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); confirm.mutate(code); }}>
        <p className="hint">{tr('Код отправлен: {to}. Он действует пять минут.', { to: value })}</p>
        <CodeInput label={tr('Код')} value={code} onChange={setCode} onFull={(v) => confirm.mutate(v)} error={confirm.error?.message} />
        <button className="btn primary wide" disabled={confirm.isPending || code.length < 6}>{tr('Подтвердить')}</button>
        <button type="button" className="link" onClick={() => { setAsked(false); setCode(''); confirm.reset(); }}>{tr('Изменить адрес или отправить ещё раз')}</button>
      </form>
    );
  }
  const fields = send.error && 'fields' in send.error ? (send.error as { fields: Record<string, string> }).fields.value : undefined;
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
      <label className="input-field">
        <span>{tr(CONTACTS[kind])}</span>
        <input className="input" autoFocus required type={kind === 'email' ? 'email' : 'tel'} autoComplete={kind === 'email' ? 'email' : 'tel'} placeholder={kind === 'email' ? 'name@example.com' : '+1 202 555 01 23'} value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!send.error || undefined} />
        {send.error && <small className="form-error" role="alert">{fields ?? send.error.message}</small>}
      </label>
      <button className="btn primary wide" disabled={send.isPending}>{send.isPending ? tr('Отправляем…') : tr('Отправить код')}</button>
    </form>
  );
}
function CodeWayDialog({ kind, to, onAdded }: { kind: WayKind; to: string | null; onAdded: (r: WayAdded) => void }) {
  const on = useStep(() => api.post<WayAdded>('/signin/ways/code', { kind }), onAdded);
  if (!to && kind !== 'telegram') return <ContactForm kind={kind === 'sms' ? 'phone' : 'email'} onDone={() => on.mutate()} />;
  return (
    <div className="form">
      <p>{kind === 'telegram' ? tr('Коды для входа будет присылать бот компании.') : tr('Коды для входа будут приходить на {to}.', { to: to! })}</p>
      {on.error && <p className="form-error" role="alert">{on.error.message}</p>}
      <button type="button" className="btn primary wide" disabled={on.isPending} onClick={() => on.mutate()}>{tr('Включить')}</button>
    </div>
  );
}

/** Способы второго шага. first: настройка обязательна прямо сейчас, лишнего не показываем. */
export function MyWays({ first }: { first?: boolean }) {
  const { data, error } = useMine();
  const [adding, setAdding] = useState<WayKind | null>(null);
  const remove = useSend((id: string) => api.del(`/signin/ways/${id}`), { refresh: FRESH, done: tr('Способ убран') });
  const renew = useSend(() => api.post<WayAdded>('/signin/backup'), { refresh: FRESH, onDone: (r) => showCodes(r.codes) });
  const done = (r: WayAdded) => {
    setAdding(null);
    showCodes(r.codes);
    say(tr('Способ добавлен'));
    void refresh('/');
  };
  if (error) return <p className="form-error">{error.message}</p>;
  if (!data) return <Loading />;
  const offer = data.offers.find((o) => o.kind === adding);
  if (!data.ways.length && !data.offers.length) return <p className="hint">{tr('Пока вход только по паролю. Другие способы включает администратор.')}</p>;
  return (
    <div className="form signin">
      {data.ways.length > 0 && (
        <div className="panel">
          {data.ways.map((w) => {
            const I = ICON[w.kind];
            return (
              <div key={w.id} className="plain-row">
                <I size={18} aria-hidden="true" />
                <span><b>{w.name || tr(WAYS[w.kind].name)}</b><small>{w.name && `${tr(WAYS[w.kind].name)}. `}{w.seenAt ? tr('Последний раз: {date}', { date: when(w.seenAt) }) : tr('Настроено {date}', { date: when(w.createdAt) })}</small></span>
                <ConfirmButton title={tr('Убрать этот способ входа?')} text={tr('Чтобы вернуть его, понадобится настроить всё заново.')} confirm={tr('Убрать')} disabled={remove.isPending} onConfirm={() => remove.mutate(w.id)}>{tr('Убрать')}</ConfirmButton>
              </div>
            );
          })}
          <div className="plain-row">
            <span><b>{tr('Запасные коды')}</b><small>{data.backup ? tr('Осталось {codes}', { codes: count(data.backup, ['код', 'кода', 'кодов']) }) : tr('Кодов не осталось')}</small></span>
            <ConfirmButton title={tr('Создать новые запасные коды?')} text={tr('Прежние перестанут действовать.')} confirm={tr('Создать')} disabled={renew.isPending} onConfirm={() => renew.mutate()}>{tr('Создать новые')}</ConfirmButton>
          </div>
        </div>
      )}
      {!data.ways.length && !first && <p className="hint">{tr('Сейчас вход только по паролю. Второй шаг защитит вас, даже если пароль узнает кто-то ещё.')}</p>}
      {data.offers.length > 0 && (
        <div className="way-offers">
          {data.offers.map((o) => {
            const I = ICON[o.kind];
            return (
              <button key={o.kind} type="button" className="way-offer" onClick={() => setAdding(o.kind)}>
                <I size={20} aria-hidden="true" />
                <span><b>{data.ways.some((w) => w.kind === o.kind) ? tr('Добавить ещё: {name}', { name: tr(WAYS[o.kind].name) }) : tr(WAYS[o.kind].name)}</b><small>{tr(WAYS[o.kind].about)}</small></span>
              </button>
            );
          })}
        </div>
      )}
      <Dialog open={!!offer} onOpenChange={(o) => !o && setAdding(null)} title={offer ? tr(WAYS[offer.kind].name) : ''}>
        <div className="signin">{offer?.kind === 'app' ? <AppDialog onAdded={done} /> : offer?.kind === 'key' ? <KeyDialog onAdded={done} /> : offer && <CodeWayDialog kind={offer.kind} to={offer.to} onAdded={done} />}</div>
      </Dialog>
    </div>
  );
}

/** Почта и телефон для кодов. Пока отправлять их нечем, блок пустой. */
export function MyContacts() {
  const { data } = useMine();
  const [adding, setAdding] = useState<ContactKind | null>(null);
  const remove = useSend((kind: ContactKind) => api.del(`/signin/contacts/${kind}`), { refresh: FRESH, done: tr('Адрес убран') });
  const saved = () => {
    setAdding(null);
    say(tr('Адрес подтверждён'));
    void refresh(...FRESH);
  };
  if (!data || (!data.contacts.length && !data.contactKinds.length)) return null;
  const kinds = (['email', 'phone'] as const).filter((k) => data.contactKinds.includes(k) || data.contacts.some((c) => c.kind === k));
  return (
    <section className="signin-part signin">
      <h2>{tr('Почта и телефон')}</h2>
      <p className="hint">{tr('На них приходят коды для входа и восстановления пароля.')}</p>
      <div className="panel">
        {kinds.map((kind) => {
          const c = data.contacts.find((x) => x.kind === kind);
          const I = kind === 'email' ? Mail : Phone;
          return (
            <div key={kind} className="plain-row">
              <I size={18} aria-hidden="true" />
              <span><b>{c?.value ?? tr(CONTACTS[kind])}</b><small>{c ? tr('Подтверждено {date}', { date: when(c.confirmedAt) }) : tr('Не подтверждено')}</small></span>
              {data.contactKinds.includes(kind) && <button type="button" className="btn" onClick={() => setAdding(kind)}>{c ? tr('Изменить') : tr('Подтвердить')}</button>}
              {c && <ConfirmButton title={tr('Убрать этот адрес?')} text={tr('Коды на него больше приходить не будут. Если им пользовался второй шаг, исчезнет и он.')} confirm={tr('Убрать')} disabled={remove.isPending} onConfirm={() => remove.mutate(kind)}>{tr('Убрать')}</ConfirmButton>}
            </div>
          );
        })}
      </div>
      <Dialog open={!!adding} onOpenChange={(o) => !o && setAdding(null)} title={adding ? tr(CONTACTS[adding]) : ''}>
        <div className="signin">{adding && <ContactForm kind={adding} onDone={saved} />}</div>
      </Dialog>
    </section>
  );
}

/** Где открыт вход. «Выйти везде, кроме этого» закрывает остальные сеансы и забывает запомненные устройства. */
export function MyDevices() {
  const { data, error } = useGet<DeviceView[]>('/signin/devices');
  const drop = useSend((d: DeviceView) => api.post('/signin/devices/drop', { sessionId: d.sessionId, deviceId: d.deviceId }), { refresh: ['/signin/devices'], done: tr('Вход на этом устройстве закрыт') });
  const others = useSend(() => api.post('/signin/devices/others'), { refresh: ['/signin/devices'], done: tr('На остальных устройствах вход закрыт') });
  if (error) return <p className="form-error">{error.message}</p>;
  if (!data) return <Loading />;
  return (
    <section className="signin-part signin">
      <h2>{tr('Где вы вошли')}</h2>
      <div className="panel">
        {data.map((d) => (
          <div key={d.sessionId ?? d.deviceId} className="plain-row">
            <span>
              <b>{d.name}</b>
              <small>{d.current ? tr('Это устройство') : d.sessionId ? tr('Был активен {date}', { date: when(d.seenAt) }) : tr('Вход закрыт, но второй шаг здесь не спросим')}{d.ip && `, ${d.ip}`}{d.sessionId && d.trusted && `. ${tr('Второй шаг не спрашиваем')}`}</small>
            </span>
            {!d.current && <button type="button" className="btn" disabled={drop.isPending} onClick={() => drop.mutate(d)}>{d.sessionId ? tr('Выйти') : tr('Забыть')}</button>}
          </div>
        ))}
      </div>
      {data.some((d) => !d.current) && <div><button type="button" className="btn" disabled={others.isPending} onClick={() => others.mutate()}>{tr('Выйти везде, кроме этого')}</button></div>}
    </section>
  );
}

export function MyPassword() {
  const [open, setOpen] = useState(false);
  return (
    <section className="signin-part signin">
      <h2>{tr('Пароль')}</h2>
      <div><button type="button" className="btn" onClick={() => setOpen(true)}>{tr('Сменить пароль')}</button></div>
      <Dialog open={open} onOpenChange={setOpen} title={tr('Смена пароля')}><PasswordForm onDone={() => setOpen(false)} /></Dialog>
    </section>
  );
}
