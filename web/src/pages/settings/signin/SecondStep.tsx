// Второй шаг: код или ключ. Один и тот же при входе, повторном подтверждении и восстановлении пароля.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { count } from '@crm/shared/plural';
import { tr } from '@crm/shared/i18n';
import { isCodeKind, WAYS, type SecondAsk, type SigninReply, type WayKind } from '@crm/shared/signin';
import { api, ApiFail } from '../../../app/api';
import { Toggle } from '../../../ui/kit';
import { keysWork, signWithKey, useStep } from './keys';
import './signin.css';

type Way = WayKind | 'backup';
const nameOf = (w: Way) => (w === 'backup' ? tr('Запасной код') : tr(WAYS[w].name));

/** Поле для кода. Шесть цифр отправляются сами. */
export function CodeInput({ value, onChange, onFull, error, label }: { value: string; onChange: (v: string) => void; onFull?: (v: string) => void; error?: string; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (error) ref.current?.select();
  }, [error]);
  return (
    <label className="input-field">
      <span>{label}</span>
      <input ref={ref} className="input code-input" autoFocus required inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={value} aria-invalid={!!error || undefined}
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '').slice(0, 6);
          onChange(next);
          if (next.length === 6 && next !== value) onFull?.(next);
        }} />
      {error && <small className="form-error" role="alert">{error}</small>}
    </label>
  );
}

export function SecondStep({ ask, onDone, onRestart }: { ask: SecondAsk; onDone: () => void; onRestart: () => void }) {
  const usable = ask.ways.filter((w) => w.kind !== 'key' || keysWork());
  const all: Way[] = [...usable.map((w) => w.kind), ...(ask.backup ? ['backup' as const] : [])];
  const [way, setWay] = useState<Way>(all[0] ?? 'backup');
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [sentTo, setSentTo] = useState<{ to: string | null } | null>(null);
  const pass = useStep(async (value: string) => {
    const key = way === 'key' ? await signWithKey('/signin/second/key') : undefined;
    return api.post<SigninReply>('/signin/second', { way, code: value, key, remember });
  }, onDone);
  const send = useStep(() => api.post<{ to: string | null }>('/signin/second/send', { way }), (r) => {
    setSentTo(r);
    setCode('');
    pass.reset();
  });
  const failed = pass.error ?? send.error;
  const over = failed instanceof ApiFail && failed.code === 'start_over';
  useEffect(() => {
    if (over) onRestart();
  }, [over, onRestart]);
  const pick = (w: Way) => {
    setWay(w);
    setCode('');
    setSentTo(null);
    pass.reset();
    send.reset();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    pass.mutate(code);
  };
  if (!all.length) return <p role="alert">{tr('Этот браузер не умеет работать с ключами входа, а других способов у вас нет. Откройте систему в другом браузере или обратитесь к администратору.')}</p>;
  const waiting = isCodeKind(way) && !sentTo;
  const to = isCodeKind(way) ? (sentTo?.to ?? ask.ways.find((w) => w.kind === way)?.to) : null;
  return (
    <form className="form" onSubmit={submit}>
      {way === 'app' && <p className="hint">{tr('Откройте приложение с кодами и введите шесть цифр.')}</p>}
      {way === 'key' && <p className="hint">{tr('Подтвердите вход лицом, отпечатком или аппаратным ключом.')}</p>}
      {way === 'backup' && <p className="hint">{tr('Введите один из кодов, которые вы сохранили при настройке. Каждый работает один раз.')}</p>}
      {isCodeKind(way) && <p className="hint">{sentTo ? (to ? tr('Код отправлен: {to}. Он действует пять минут.', { to }) : tr('Код отправлен. Он действует пять минут.')) : to ? tr('Отправим код на {to}.', { to }) : tr('Отправим вам код.')}</p>}

      {way === 'backup' ? (
        <label className="input-field">
          <span>{tr('Запасной код')}</span>
          <input className="input code-input" autoFocus required autoCapitalize="none" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={!!pass.error || undefined} />
          {pass.error && <small className="form-error" role="alert">{pass.error.message}</small>}
        </label>
      ) : way !== 'key' && !waiting ? <CodeInput key={way} label={tr('Код')} value={code} onChange={setCode} onFull={(v) => pass.mutate(v)} error={pass.error?.message} /> : null}
      {way === 'key' && pass.error && <p className="form-error" role="alert">{pass.error.message}</p>}
      {send.error && <p className="form-error" role="alert">{send.error.message}</p>}

      {ask.rememberDays > 0 && <Toggle on={remember} onChange={setRemember}>{tr('Не спрашивать на этом устройстве {days}', { days: count(ask.rememberDays, ['день', 'дня', 'дней']) })}</Toggle>}
      {waiting ? (
        <button type="button" className="btn primary wide" disabled={send.isPending} onClick={() => send.mutate()}>{send.isPending ? tr('Отправляем…') : tr('Отправить код')}</button>
      ) : (
        <button className="btn primary wide" disabled={pass.isPending || (way !== 'key' && !code)}>{pass.isPending ? tr('Проверяем…') : way === 'key' ? tr('Подтвердить ключом') : tr('Подтвердить')}</button>
      )}
      {sentTo && <button type="button" className="link" disabled={send.isPending} onClick={() => send.mutate()}>{tr('Отправить ещё раз')}</button>}
      {all.length > 1 && (
        <div className="other-ways">
          <span className="hint">{tr('Другой способ')}</span>
          {all.filter((w) => w !== way).map((w) => <button key={w} type="button" className="link" onClick={() => pick(w)}>{nameOf(w)}</button>)}
        </div>
      )}
    </form>
  );
}
