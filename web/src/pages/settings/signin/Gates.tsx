// Окна и экраны, которые появляются сами: подтверждение личности, запасные коды, второй шаг посреди сеанса, обязательная настройка.
import { Copy, Download } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { SecondAsk, SigninOptions, SigninReply } from '@crm/shared/signin';
import { api, refresh, useGet } from '../../../app/api';
import { BrandMark } from '../../../app/brand';
import { Dialog, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { keysWork, signWithKey, useStep } from './keys';
import { MyWays } from './Mine';
import { useCodes, useProof } from './ask';
import { SecondStep } from './SecondStep';

/** Окно появляется и посреди чужого дела, например за шаг до имени и пароля Instagram: чей пароль нужен, говорим прямо. */
function ProofForm({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [second, setSecond] = useState<SecondAsk | null>(null);
  const { data: options } = useGet<SigninOptions>('/signin/options');
  const next = (r: SigninReply) => (r.ok ? onDone() : setSecond(r.second));
  const send = useStep(() => api.post<SigninReply>('/signin/prove', { password }), next);
  const byKey = useStep(async () => api.post<SigninReply>('/signin/key', { key: await signWithKey('/signin/key/ask') }), next);
  const restart = useCallback(() => setSecond(null), []);
  if (second) return <SecondStep ask={{ ...second, rememberDays: 0 }} onDone={onDone} onRestart={restart} />;
  const error = send.error ?? byKey.error;
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); e.stopPropagation(); send.mutate(); }}>
      <label className="input-field">
        <span>{tr('Пароль, с которым вы входите в CRM')}</span>
        <input className="input" type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error || undefined} />
        {error && <small className="form-error" role="alert">{error.message}</small>}
      </label>
      <button className="btn primary wide" disabled={send.isPending || !password}>{send.isPending ? tr('Проверяем…') : tr('Продолжить')}</button>
      {options?.keyLogin && keysWork() && <button type="button" className="btn wide" disabled={byKey.isPending} onClick={() => byKey.mutate()}>{tr('Подтвердить ключом')}</button>}
    </form>
  );
}

function Codes({ codes }: { codes: string[] }) {
  const text = codes.join('\n');
  const copy = () => navigator.clipboard.writeText(text).then(() => say(tr('Скопировано')), () => say(tr('Браузер не дал скопировать. Выделите коды и скопируйте вручную')));
  return (
    <div className="form signin">
      <p className="hint">{tr('Если телефона не будет под рукой, войдите одним из этих кодов. Каждый работает один раз. Больше мы их не покажем, но всегда можно создать новые.')}</p>
      <ul className="backup-codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="row wrap">
        <button type="button" className="btn" onClick={copy}><Copy size={15} /> {tr('Скопировать')}</button>
        <a className="btn" download="crm-codes.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}><Download size={15} /> {tr('Скачать')}</a>
      </div>
      <button type="button" className="btn primary wide" onClick={() => useCodes.setState({ codes: null })}>{tr('Коды сохранены')}</button>
    </div>
  );
}

/** Ставится один раз, в корне приложения: окно нужно на любой странице, даже до входа в меню. */
export function SigninWindows() {
  const done = useProof((s) => s.done);
  const codes = useCodes((s) => s.codes);
  return (
    <>
      <Dialog open={!!done} onOpenChange={(o) => !o && done?.(false)} title={tr('Подтвердите, что это вы')} about={tr('Это важное действие, а вы вошли больше десяти минут назад.')}>
        {done && <ProofForm onDone={() => done(true)} />}
      </Dialog>
      <Dialog open={!!codes} onOpenChange={(o) => !o && useCodes.setState({ codes: null })} title={tr('Сохраните запасные коды')}>
        {codes && <Codes codes={codes} />}
      </Dialog>
    </>
  );
}

const Leave = () => <button type="button" className="link" onClick={() => void api.post('/logout').catch(() => {}).finally(() => location.replace('/'))}>{tr('Выйти')}</button>;

/** Второй шаг включили, когда сеанс уже был открыт. */
export function SecondGate() {
  const [ask, setAsk] = useState<SecondAsk | null>(null);
  const start = useStep(() => api.post<SigninReply>('/signin/prove'), (r) => (r.ok ? void refresh('/') : setAsk(r.second)));
  const { mutate } = start;
  useEffect(() => mutate(), [mutate]);
  const restart = useCallback(() => mutate(), [mutate]);
  return (
    <main className="gate">
      <div className="gate-card">
        <BrandMark big />
        <h1>{tr('Второй шаг')}</h1>
        {start.error ? <p className="form-error" role="alert">{start.error.message}</p> : ask ? <SecondStep ask={ask} onDone={() => void refresh('/')} onRestart={restart} /> : <Loading />}
        <Leave />
      </div>
    </main>
  );
}

/** Второй шаг обязателен, а способа ещё нет: сначала настройка, потом всё остальное. */
export function SetupGate() {
  return (
    <main className="gate">
      <div className="gate-card wide">
        <BrandMark big />
        <h1>{tr('Защитите свой вход')}</h1>
        <p className="hint">{tr('Для вашей роли кроме пароля нужен второй шаг. Выберите удобный способ, это две минуты. Дальше система попросит его только при входе.')}</p>
        <MyWays first />
        <Leave />
      </div>
    </main>
  );
}
/** Вход закрыт по адресу сети или по времени. */
export function OutsideGate({ text }: { text: string }) {
  return (
    <main className="gate">
      <div className="gate-card">
        <BrandMark big />
        <h1>{tr('Сейчас войти нельзя')}</h1>
        <p role="alert">{text}</p>
        <button type="button" className="btn primary wide" onClick={() => void refresh('/')}>{tr('Проверить ещё раз')}</button>
        <Leave />
      </div>
    </main>
  );
}
