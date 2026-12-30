// Подключение ящика: для известных почт хватает адреса и пароля приложения, остальное спрятано.
import { ExternalLink } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { isMicrosoft, MAIL_PRESETS, MAIL_TLS, NO_MICROSOFT, type MailboxView, type MailServer, type MailTls } from '@crm/shared/mail';
import { api, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Chips, ConfirmButton, Dialog, NumberField, Picker, Segmented, Toggle } from '../../../ui/kit';

type Preset = (typeof MAIL_PRESETS)[number]['id'] | 'other' | 'microsoft';
const DOMAINS: [RegExp, Preset][] = [[/^(gmail|googlemail)\.com$/, 'gmail'], [/^(icloud|me|mac)\.com$/, 'icloud'], [/^(yahoo\.(?!co\.jp$)[a-z.]+|ymail\.com|rocketmail\.com)$/, 'yahoo'], [/^fastmail\.[a-z.]+$/, 'fastmail'], [/^(zoho|zohomail)\.com$/, 'zoho'], [/^gmx\.(com|us)$/, 'gmx'], [/^(yandex\.[a-z.]+|ya\.ru)$/, 'yandex'], [/^(mail|bk|list|inbox|internet)\.ru$/, 'mailru'], [/^(outlook|hotmail|live|msn)\./, 'microsoft']];
const guess = (address: string): Preset | null => {
  const domain = address.trim().toLowerCase().split('@')[1] ?? '';
  return DOMAINS.find(([re]) => re.test(domain))?.[1] ?? null;
};
const presetOf = (b: MailboxView | null): Preset | null => b && (MAIL_PRESETS.find((p) => p.smtp.host === b.smtp.host)?.id ?? 'other');
const EMPTY: MailServer = { host: '', port: 465, tls: 'ssl' };
const PORTS: Record<'smtp' | 'imap', Record<MailTls, number>> = { smtp: { ssl: 465, start: 587, none: 25 }, imap: { ssl: 993, start: 143, none: 143 } };

function ServerFields({ kind, value, error, onChange }: { kind: 'smtp' | 'imap'; value: MailServer; error?: string; onChange: (s: MailServer) => void }) {
  const title = kind === 'smtp' ? tr('Сервер отправки, SMTP') : tr('Сервер приёма, IMAP');
  return (
    <fieldset className="mail-server">
      <legend>{title}</legend>
      <div className="mail-host">
        <input className="input" required aria-label={tr('Адрес сервера')} spellCheck={false} placeholder={kind === 'smtp' ? 'smtp.example.com' : 'imap.example.com'} value={value.host} aria-invalid={!!error || undefined} onChange={(e) => onChange({ ...value, host: e.target.value })} />
        <NumberField label={tr('Порт')} min={1} max={65_535} value={value.port} onChange={(port) => onChange({ ...value, port })} />
      </div>
      <Segmented label={tr('Шифрование')} value={value.tls} options={(Object.keys(MAIL_TLS) as MailTls[]).map((v) => ({ value: v, label: tr(MAIL_TLS[v]) }))} onChange={(tls) => onChange({ ...value, tls, port: value.port === PORTS[kind][value.tls] ? PORTS[kind][tls] : value.port })} />
      {value.tls === 'none' && <small className="hint">{tr('Только для сервера внутри своей сети. Его адрес добавляют в файл настроек сервера, CRM_INNER_HOSTS.')}</small>}
      {error && <small className="form-error" role="alert">{error}</small>}
    </fieldset>
  );
}

export function BoxDialog({ box, onClose, onSaved }: { box: MailboxView | null; onClose: () => void; onSaved: (id: string, ready: boolean) => void }) {
  const d = useDirectory();
  const [name, setName] = useState(box?.name ?? '');
  const [address, setAddress] = useState(box?.address ?? '');
  const [password, setPassword] = useState('');
  const [sender, setSender] = useState(box?.sender ?? '');
  const [login, setLogin] = useState(box && box.login !== box.address ? box.login : '');
  const [picked, setPicked] = useState<Preset | null>(presetOf(box));
  const [smtp, setSmtp] = useState<MailServer>(box?.smtp ?? EMPTY);
  const [imap, setImap] = useState<MailServer>(box?.imap ?? { ...EMPTY, port: 993 });
  const [reads, setReads] = useState(box ? !!box.imap : true);
  const [checker, setChecker] = useState(box?.checker ?? '');
  const [closed, setClosed] = useState(!!box && box.roleIds.length + box.teamIds.length > 0);
  const [roleIds, setRoleIds] = useState(box?.roleIds ?? []);
  const [teamIds, setTeamIds] = useState(box?.teamIds ?? []);
  const [hourly, setHourly] = useState<number | null>(box?.hourly ?? null);
  const kind = picked ?? guess(address);
  const preset = MAIL_PRESETS.find((p) => p.id === kind);
  const microsoft = kind === 'microsoft' || isMicrosoft(smtp.host) || isMicrosoft(address.split('@')[1] ?? '');
  // У почты на своём домене серверы те же, что у обычной, поэтому адрес ничего не подсказывает: вид выбирает человек.
  const servers = preset ? { smtp: preset.smtp, imap: preset.imap, checker: preset.checker } : { smtp, imap, checker };
  const body = {
    name: name.trim() || address.trim(), address, sender, login: preset ? '' : login, ...(password ? { password } : {}), smtp: servers.smtp, imap: reads ? servers.imap : null, checker: servers.checker,
    roleIds: closed ? roleIds : [], teamIds: closed ? teamIds : [], hourly: hourly ?? preset?.hourly ?? 50,
  };
  const save = useSend(() => (box ? api.patch<{ id?: string }>(`/mail/boxes/${box.id}`, body) : api.post<{ id?: string }>('/mail/boxes', body)), {
    refresh: ['/mail', '/inbox/channels', '/signin', '/settings/signin'], done: tr('Сохранено'), onDone: (r) => onSaved(box?.id ?? r.id!, !!password || !!box?.hasPassword),
  });
  const off = useSend(() => api.del(`/mail/boxes/${box!.id}`), { refresh: ['/mail', '/inbox/channels', '/signin', '/settings/signin'], done: tr('Ящик отключён'), onDone: onClose });
  const fields = save.error?.fields ?? {};
  const error = (key: string) => fields[key] ?? Object.entries(fields).find(([k]) => k.startsWith(`${key}.`))?.[1];
  const line = (key: string) => error(key) && <small className="form-error" role="alert">{error(key)}</small>;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={box ? box.address : tr('Подключить почтовый ящик')}>
      <form className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <label className="input-field"><span>{tr('Адрес почты')}</span><input className="input" type="email" autoFocus={!box} required spellCheck={false} placeholder="info@example.com" value={address} onChange={(e) => setAddress(e.target.value)} aria-invalid={!!error('address') || undefined} />{line('address')}</label>
        <div className="input-field">
          <span>{tr('Чья это почта')}</span>
          <div className="row wrap">
            {[...MAIL_PRESETS.map((p) => ({ id: p.id as Preset, name: p.name })), { id: 'microsoft' as Preset, name: 'Outlook' }, { id: 'other' as Preset, name: tr('Другая') }].map((p) => <button key={p.id} type="button" className="chip" aria-pressed={kind === p.id} onClick={() => setPicked(p.id)}>{p.name}</button>)}
          </div>
        </div>
        {microsoft ? <p className="mail-note" role="status">{tr(NO_MICROSOFT)}</p> : kind && (
          <>
            {preset && <p className="mail-note">{tr(preset.about)} <a href={preset.help} target="_blank" rel="noreferrer">{tr('Как это сделать')} <ExternalLink size={13} /></a></p>}
            <label className="input-field">
              <span>{preset && !preset.plain ? tr('Пароль приложения') : tr('Пароль')}</span>
              <input className="input" type="password" autoComplete="new-password" required={!box?.hasPassword} placeholder={box?.hasPassword ? tr('Оставить прежний') : ''} value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error('password') || undefined} />
              <small className="hint">{tr('Хранится зашифрованным. Посмотреть его потом нельзя, только заменить.')}</small>
              {line('password')}
            </label>
            <label className="input-field"><span>{tr('От чьего имени письма')}</span><input className="input" maxLength={100} placeholder={tr('Например, Магазин «Ромашка»')} value={sender} onChange={(e) => setSender(e.target.value)} /></label>
            <label className="input-field"><span>{tr('Название ящика для сотрудников')}</span><input className="input" maxLength={80} placeholder={address || tr('Например, Продажи')} value={name} onChange={(e) => setName(e.target.value)} />{line('name')}</label>
            <Toggle on={reads} onChange={setReads}>{tr('Принимать письма')}</Toggle>
            {!preset && (
              <>
                <ServerFields kind="smtp" value={smtp} error={error('smtp')} onChange={setSmtp} />
                {reads && <ServerFields kind="imap" value={imap} error={error('imap')} onChange={setImap} />}
                <label className="input-field"><span>{tr('Логин')}</span><input className="input" spellCheck={false} autoComplete="off" placeholder={tr('Такой же, как адрес')} value={login} onChange={(e) => setLogin(e.target.value)} /></label>
                {reads && (
                  <label className="input-field">
                    <span>{tr('Кто проверяет отправителя')}</span>
                    <input className="input" spellCheck={false} placeholder="mx.example.com" value={checker} onChange={(e) => setChecker(e.target.value)} />
                    <small className="hint">{tr('Имя вашего почтового сервера: оно стоит первым в заголовке Authentication-Results любого письма. Без него система не отличит настоящий адрес клиента от поддельного, и письма не попадут в заявку сами, пока клиент не ответит на ваше.')}</small>
                    {line('checker')}
                  </label>
                )}
              </>
            )}
            <Toggle on={closed} onChange={setClosed}>{tr('Открыть только выбранным')}</Toggle>
            {closed && (
              <>
                <div className="input-field"><span>{tr('Роли')}</span><Chips options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={roleIds} onChange={setRoleIds} />{line('roleIds')}</div>
                <div className="input-field"><span>{tr('Команды')}</span><Picker multiple label={tr('Команды')} placeholder={tr('Не выбраны')} value={teamIds} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={setTeamIds} />{line('teamIds')}</div>
                <p className="hint">{roleIds.length + teamIds.length ? tr('Писем этого ящика не увидят даже те, кому открыты все «Входящие». Администратор видит всё.') : tr('Никто не выбран: ящик останется открыт всем, у кого есть «Входящие».')}</p>
              </>
            )}
            <div className="input-field">
              <span>{tr('Сколько писем в час система может отправить сама')}</span>
              <NumberField label={tr('Писем в час')} min={1} max={10_000} value={hourly ?? preset?.hourly ?? 50} onChange={setHourly} />
              <small className="hint">{tr('Остальные подождут своей очереди. Ответы сотрудников и коды входа уходят всегда. Новому ящику не стоит сразу слать много: почта сочтёт его источником спама.')}</small>
            </div>
          </>
        )}
        {save.error && !Object.keys(fields).length && <p className="form-error" role="alert">{save.error.message}</p>}
        {save.error && fields.smtp && preset && <p className="form-error" role="alert">{save.error.message}</p>}
        <div className="dialog-actions">
          {box && <ConfirmButton title={tr('Отключить ящик {address}?', { address: box.address })} text={tr('Письма перестанут приходить и уходить, пароль сотрётся. Переписка останется.')} confirm={tr('Отключить')} onConfirm={() => off.mutate()}>{tr('Отключить')}</ConfirmButton>}
          <button className="btn primary" disabled={save.isPending || microsoft || !kind}>{password || box?.hasPassword ? tr('Сохранить и проверить') : tr('Сохранить')}</button>
        </div>
        {off.error && <p className="form-error" role="alert">{off.error.message}</p>}
      </form>
    </Dialog>
  );
}
