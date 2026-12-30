// Вход клиента: адрес, код, а если нужно, выбор карточки или короткая анкета.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PortalLook, PortalWay, SigninReply } from '@crm/shared/portal';
import { api, queryClient, useSend } from '../../app/api';
import { BrandMark, useBrand } from '../../app/brand';
import { FieldsForm } from '../../ui/fields';
import { Segmented } from '../../ui/kit';
import { CodeInput } from '../settings/signin/SecondStep';

/** Код можно попросить снова через минуту. */
const PAUSE = 60;
const ASK: Record<PortalWay, { label: () => string; hint: () => string; type: string; complete: string; mode: 'email' | 'tel' | 'text' }> = {
  email: { label: () => tr('Ваша почта'), hint: () => tr('Пришлём на неё код. Пароль не нужен.'), type: 'email', complete: 'email', mode: 'email' },
  sms: { label: () => tr('Ваш телефон'), hint: () => tr('Пришлём SMS с кодом. Пароль не нужен.'), type: 'tel', complete: 'tel', mode: 'tel' },
  telegram: { label: () => tr('Почта или телефон, которые вы нам оставляли'), hint: () => tr('Код придёт в Телеграм, где вы с нами переписывались.'), type: 'text', complete: 'username', mode: 'text' },
};
type Step = { at: 'address' } | { at: 'code' } | Exclude<SigninReply, { next: 'in' }>;

export function SignIn({ look }: { look: PortalLook }) {
  const brand = useBrand();
  const [way, setWay] = useState<PortalWay>(look.ways[0]?.id ?? 'email');
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<Step>({ at: 'address' });
  const [data, setData] = useState<RowData>({});
  const [left, setLeft] = useState(0);
  const [again, setAgain] = useState('');
  useEffect(() => {
    if (!left) return;
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  const next = (r: SigninReply) => {
    if (r.next === 'in') return void queryClient.resetQueries();
    if (r.next === 'register') setData(r.values);
    setStep(r);
  };
  const ask = useSend(() => api.post('/portal/code', { way, address }), { onDone: () => { setStep({ at: 'code' }); setCode(''); setAgain(''); setLeft(PAUSE); } });
  const enter = useSend((typed: string) => api.post<SigninReply>('/portal/enter', { code: typed }), { onDone: next });
  const choose = useSend((id: string) => api.post<SigninReply>('/portal/choose', { id }), { onDone: next });
  const register = useSend(() => api.post<SigninReply>('/portal/register', { data }), { onDone: next });
  const failed = enter.error ?? choose.error ?? register.error;
  // Вход остался открытым слишком долго: сервер его уже забыл.
  useEffect(() => {
    if (failed?.code !== 'flow') return;
    setAgain(failed.message);
    setStep({ at: 'address' });
    for (const x of [enter, choose, register]) x.reset();
  }, [failed]);
  const card = (title: string, about: string, body: ReactNode) => (
    <main className="gate portal-gate">
      <div className="gate-card">
        <BrandMark big />
        <h1>{title}</h1>
        {about && <p className="hint portal-hello">{about}</p>}
        {body}
      </div>
    </main>
  );
  const back = <button type="button" className="link" onClick={() => { setStep({ at: 'address' }); enter.reset(); }}>{tr('Указать другой адрес')}</button>;

  if (!('at' in step)) {
    if (step.next === 'choose') {
      return card(tr('Кто вы?'), tr('Этот адрес указан у нескольких клиентов.'), (
        <>
          <ul className="portal-choose">{step.clients.map((c) => <li key={c.id}><button type="button" className="btn wide" disabled={choose.isPending} onClick={() => choose.mutate(c.id)}>{c.name || tr('Без названия')}</button></li>)}</ul>
          {choose.error && <p className="form-error" role="alert">{choose.error.message}</p>}
        </>
      ));
    }
    return card(tr('Расскажите о себе'), step.form.length ? '' : tr('Осталось создать кабинет.'), (
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (!register.isPending) register.mutate(); }} noValidate>
        {step.form.length > 0 && <FieldsForm fields={step.form} values={data} onChange={setData} errors={register.error?.fields} />}
        {register.error && <p className="form-error" role="alert">{register.error.message}</p>}
        <button className="btn primary wide" disabled={register.isPending}>{register.isPending ? tr('Создаём…') : tr('Создать кабинет')}</button>
        {back}
      </form>
    ));
  }
  if (step.at === 'code') {
    const text = look.signup === 'open' && way !== 'telegram' ? tr('Мы отправили код из шести цифр: {address}', { address }) : way === 'telegram' ? tr('Если мы переписывались с вами в Телеграме, код из шести цифр придёт туда.') : tr('Если этот адрес есть у нас, на него придёт код из шести цифр: {address}', { address });
    return card(tr('Введите код'), text, (
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (code.length === 6 && !enter.isPending) enter.mutate(code); }}>
        <CodeInput label={tr('Код')} value={code} onChange={setCode} onFull={(v) => !enter.isPending && enter.mutate(v)} error={enter.error?.message} />
        <button className="btn primary wide" disabled={code.length < 6 || enter.isPending}>{enter.isPending ? tr('Входим…') : tr('Войти')}</button>
        {left > 0 ? <p className="hint">{tr('Новый код можно попросить через {n} с', { n: left })}</p> : <button type="button" className="link" disabled={ask.isPending} onClick={() => ask.mutate()}>{tr('Прислать код ещё раз')}</button>}
        {ask.error && <p className="form-error" role="alert">{ask.error.message}</p>}
        {way === 'email' && <p className="hint">{tr('Письма нет? Посмотрите в папке «Спам».')}</p>}
        {back}
      </form>
    ));
  }
  const title = look.title === brand.name ? tr('Вход в кабинет') : look.title;
  if (!look.ways.length) return card(title, tr('Сейчас войти нельзя: мы не можем прислать код. Напишите или позвоните нам.'), null);
  const a = ASK[way];
  const error = ask.error?.fields.address ?? ask.error?.message;
  return card(title, look.hello, (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (!ask.isPending) ask.mutate(); }} noValidate>
      {look.ways.length > 1 && <Segmented label={tr('Куда прислать код')} value={way} options={look.ways.map((w) => ({ value: w.id, label: { email: tr('Почта'), sms: tr('SMS'), telegram: tr('Телеграм') }[w.id] }))} onChange={(w) => { setWay(w); setAddress(''); ask.reset(); }} />}
      <label className="input-field">
        <span>{a.label()}</span>
        <input key={way} className="input" type={a.type} inputMode={a.mode} autoComplete={a.complete} autoCapitalize="none" spellCheck={false} autoFocus maxLength={200} value={address} aria-invalid={!!error || undefined} onChange={(e) => setAddress(e.target.value)} />
        {error ? <small className="form-error" role="alert">{error}</small> : <small className="hint">{again || a.hint()}</small>}
      </label>
      <button className="btn primary wide" disabled={ask.isPending || address.trim().length < 3}>{ask.isPending ? tr('Отправляем…') : tr('Получить код')}</button>
      {look.signup === 'invite' && <p className="hint">{tr('Кабинет открывает компания. Если вас ещё не приглашали, напишите нам.')}</p>}
    </form>
  ));
}
