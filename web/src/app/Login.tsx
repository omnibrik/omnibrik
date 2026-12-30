import { Dialog } from 'radix-ui';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Me } from '@crm/shared/directory';
import { lang, tr } from '@crm/shared/i18n';
import { WAYS, type CodeKind, type SecondAsk, type SigninOptions, type SigninReply } from '@crm/shared/signin';
import { keysWork, signWithKey, useStep } from '../pages/settings/signin/keys';
import { CodeInput, SecondStep } from '../pages/settings/signin/SecondStep';
import { say } from '../ui/toast';
import { Select } from '../ui/kit';
import { forget } from '../ui/unsaved';
import { api, queryClient, refresh, useGet, useSend } from './api';
import { BrandMark } from './brand';
import { langOptions, pickLang } from './lang';

/** Данные прежнего человека на этом компьютере новому не показываем даже на миг. who: чья правка ждёт под окном входа, ему её и вернём. */
async function enter(who?: string): Promise<void> {
  if (who && (await api.get<Me>('/me').catch(() => null))?.id === who) return queryClient.invalidateQueries();
  forget();
  // Под окном входа ещё стоит страница прежнего человека: она не переживёт, что её данные исчезли.
  if (who) return location.reload();
  await queryClient.resetQueries();
}

function Card({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  return (
    <main className="gate">
      <div className="gate-card">
        <BrandMark big />
        <h1>{title}</h1>
        {about && <p className="hint">{about}</p>}
        {children}
      </div>
    </main>
  );
}

/** До входа система не знает, кто перед ней, поэтому язык можно выбрать здесь. */
const Tongues = () => (langOptions.length < 2 ? null : (
  <div className="gate-langs" role="group" aria-label={tr('Язык')}>
    {langOptions.map((x) => <button key={x.value} type="button" className="link" lang={x.value} aria-pressed={x.value === lang()} onClick={() => pickLang(x.value)}>{x.label}</button>)}
  </div>
));

export function Login({ who }: { who?: string }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [second, setSecond] = useState<SecondAsk | null>(null);
  const [lost, setLost] = useState(false);
  const { data: options } = useGet<SigninOptions>('/signin/options');
  const done = (r: SigninReply) => (r.ok ? void enter(who) : setSecond(r.second));
  const send = useStep(() => api.post<SigninReply>('/login', { login, password }), done);
  const byKey = useStep(async () => api.post<SigninReply>('/signin/key', { key: await signWithKey('/signin/key/ask') }), done);
  const restart = useCallback(() => {
    setSecond(null);
    setPassword('');
    say(tr('Время вышло. Начните сначала'));
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };
  if (lost) return <Recover login={login} ways={options?.recovery ?? []} onBack={() => setLost(false)} />;
  if (second) {
    return (
      <Card title={tr('Второй шаг')}>
        <SecondStep ask={second} onDone={() => void enter(who)} onRestart={restart} />
        <button type="button" className="link" onClick={() => { void api.post('/signin/cancel').catch(() => {}); setSecond(null); setPassword(''); }}>{tr('Войти под другим логином')}</button>
      </Card>
    );
  }
  const error = send.error ?? byKey.error;
  return (
    <main className="gate">
      <form onSubmit={submit}>
        <BrandMark big />
        <h1>{tr('Вход')}</h1>
        {who && <p className="hint">{tr('Время сеанса вышло. Войдите снова: то, что вы ввели, осталось на месте.')}</p>}
        <label className="input-field">
          <span>{tr('Логин')}</span>
          <input className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required value={login} onChange={(e) => setLogin(e.target.value)} />
        </label>
        <label className="input-field">
          <span>{tr('Пароль')}</span>
          <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="form-error" role="alert">{error.message}</p>}
        <button className="btn primary wide" disabled={send.isPending}>
          {send.isPending ? tr('Входим…') : tr('Войти')}
        </button>
        {options?.keyLogin && keysWork() && <button type="button" className="btn wide" disabled={byKey.isPending} onClick={() => byKey.mutate()}>{tr('Войти ключом')}</button>}
        {options?.first ? <p className="hint">{tr('Первый вход: логин admin. Временный пароль напечатан в окне, где запущен сервер, и лежит в файле admin.txt в папке данных.')}</p> : options?.recovery.length ? <button type="button" className="link" onClick={() => setLost(true)}>{tr('Забыли пароль?')}</button> : <p className="hint">{tr('Логин и временный пароль выдаёт администратор.')}</p>}
        <Tongues />
      </form>
    </main>
  );
}

/** Сеанс закончился, а на странице несохранённая правка. Вход поверх неё: после него человек продолжит с того же места. */
export const LoginOver = ({ who }: { who: string }) => (
  <Dialog.Root open>
    <Dialog.Portal>
      <Dialog.Content className="gate-over" aria-describedby={undefined}>
        <Dialog.Title hidden>{tr('Вход')}</Dialog.Title>
        <Login who={who} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
);

function Recover({ login: first, ways, onBack }: { login: string; ways: CodeKind[]; onBack: () => void }) {
  const [login, setLogin] = useState(first);
  const [way, setWay] = useState<CodeKind>(ways[0]);
  const [stage, setStage] = useState<'login' | 'code' | 'password'>('login');
  const [second, setSecond] = useState<SecondAsk | null>(null);
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const send = useStep(() => api.post('/signin/recover', { login, way }), () => setStage('code'));
  const check = useStep((value: string) => api.post<SigninReply>('/signin/recover/check', { code: value }), (r) => (r.ok ? setStage('password') : setSecond(r.second)));
  const save = useStep(() => api.post('/signin/recover/password', { next }), () => {
    say(tr('Пароль изменён. Войдите с новым'));
    onBack();
  });
  const restart = useCallback(() => {
    setSecond(null);
    setStage('login');
    say(tr('Время вышло. Начните сначала'));
  }, []);
  const back = <button type="button" className="link" onClick={onBack}>{tr('Вернуться ко входу')}</button>;
  if (second) {
    return <Card title={tr('Второй шаг')}><SecondStep ask={second} onDone={() => { setSecond(null); setStage('password'); }} onRestart={restart} />{back}</Card>;
  }
  if (stage === 'code') {
    return (
      <Card title={tr('Введите код')} about={tr('Если такой сотрудник есть и его адрес подтверждён, мы отправили код. Он действует пять минут.')}>
        <form onSubmit={(e) => { e.preventDefault(); check.mutate(code); }}>
          <CodeInput label={tr('Код')} value={code} onChange={setCode} onFull={(v) => check.mutate(v)} error={check.error?.message} />
          <button className="btn primary wide" disabled={check.isPending || code.length < 6}>{tr('Подтвердить')}</button>
        </form>
        {back}
      </Card>
    );
  }
  if (stage === 'password') {
    return (
      <Card title={tr('Придумайте новый пароль')} about={tr('Не короче 10 символов. На всех устройствах нужно будет войти заново.')}>
        <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <input type="hidden" autoComplete="username" value={login} />
          <label className="input-field">
            <span>{tr('Новый пароль')}</span>
            <input className="input" type="password" autoComplete="new-password" autoFocus required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} aria-invalid={!!save.error || undefined} />
            {save.error && <small className="form-error" role="alert">{save.error.message}</small>}
          </label>
          <button className="btn primary wide" disabled={save.isPending}>{tr('Сохранить пароль')}</button>
        </form>
        {back}
      </Card>
    );
  }
  return (
    <Card title={tr('Забыли пароль?')} about={tr('Пришлём код на адрес, который вы подтвердили раньше. Если вы этого не делали, пароль сбросит администратор.')}>
      <form onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        <label className="input-field">
          <span>{tr('Логин')}</span>
          <input className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required value={login} onChange={(e) => setLogin(e.target.value)} />
        </label>
        {ways.length > 1 && <div className="input-field"><span>{tr('Куда прислать')}</span><Select label={tr('Куда прислать')} value={way} options={ways.map((w) => ({ value: w, label: tr(WAYS[w].name) }))} onChange={setWay} /></div>}
        {send.error && <p className="form-error" role="alert">{send.error.message}</p>}
        <button className="btn primary wide" disabled={send.isPending}>{tr('Отправить код')}</button>
      </form>
      {back}
    </Card>
  );
}

/** Смена пароля: при первом входе на весь экран, потом из меню профиля. */
export function PasswordForm({ first, onDone }: { first?: boolean; onDone?: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  /** При первом входе временный пароль только что вводили. Сервер попросит его, если с тех пор прошло время. */
  const [asked, setAsked] = useState(!first);
  const send = useSend(() => api.post('/me/password', { ...(asked ? { current } : {}), next }), {
    done: tr('Пароль изменён'),
    onDone: () => {
      void refresh('/');
      onDone?.();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };
  const error = (name: string) => send.error?.fields[name];
  const wrong = error('current');
  useEffect(() => { if (wrong) setAsked(true); }, [wrong]);
  return (
    <form onSubmit={submit}>
      {first && (
        <>
          <h1>{tr('Придумайте свой пароль')}</h1>
          <p className="hint">{tr('Временный пароль больше не понадобится. Новый должен быть не короче 10 символов.')}</p>
        </>
      )}
      {asked && (
        <label className="input-field">
          <span>{first ? tr('Временный пароль') : tr('Текущий пароль')}</span>
          <input className="input" type="password" autoComplete="current-password" required autoFocus={first} value={current} onChange={(e) => setCurrent(e.target.value)} aria-invalid={!!wrong} />
          {wrong && <small className="form-error">{wrong}</small>}
        </label>
      )}
      <label className="input-field">
        <span>{tr('Новый пароль')}</span>
        <input className="input" type="password" autoComplete="new-password" required minLength={10} autoFocus={first} value={next} onChange={(e) => setNext(e.target.value)} aria-invalid={!!error('next')} />
        {error('next') && <small className="form-error">{error('next')}</small>}
      </label>
      <button className="btn primary wide" disabled={send.isPending}>
        {tr('Сохранить пароль')}
      </button>
    </form>
  );
}
