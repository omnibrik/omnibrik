// Что мост спрашивает после кода: облачный пароль, код, подтверждение на телефоне, выбор из списка. Шаг рисуется по виду, а не по сети: слова приходят с сервера уже готовыми.
// Ответ живёт в этом поле и в одном запросе. В черновики, в адрес и в хранилище браузера он не попадает, а после отправки поле пустое.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { LoginAnswer, LoginField, LoginView } from '@crm/shared/messengers';
import { api, useSend } from '../../../app/api';
import { Radios } from '../../../ui/kit';

const TYPES: Record<LoginField['kind'], string> = { password: 'password', code: 'text', text: 'text', phone: 'tel', select: 'text', picture: 'text' };

/** Сколько осталось на весь вход. Часы этого компьютера могут врать: тогда молчим. */
function Ends({ at }: { at: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const s = Math.ceil((Date.parse(at) - now) / 1000);
  return s > 0 && s <= 900 ? <p className="channel-left" role="timer"><span>{s >= 60 ? tr('На весь вход осталось {n} {n|минута|минуты|минут}', { n: Math.round(s / 60) }) : tr('На весь вход осталось {n} с', { n: s })}</span></p> : null;
}

/** onStop: бросить вход. Кнопка стоит не там, где «Продолжить»: шаг сменяется сам, и палец, который шёл к одной, не должен попасть в другую. */
export function Question({ id, login: l, stopping, onStop }: { id: string; login: LoginView; stopping: boolean; onStop: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [empty, setEmpty] = useState<string[]>([]);
  const box = useRef<HTMLFormElement>(null);
  const { key, form, wait } = l;
  const answer = useSend((back: boolean) => api.post(`/messengers/${id}/login/step`, { key: key!, ...(back ? { back: true } : { values }) } satisfies LoginAnswer), { refresh: ['/messengers'] });
  const busy = answer.isPending || l.step === 'sending';
  // Новый шаг: прежний ответ ему не подходит. Пока ответ проверяется, метки у шага нет.
  useEffect(() => { if (!key) return; setValues({}); setEmpty([]); answer.reset(); }, [key]);
  // Курсор уже стоит в первом поле. Новый шаг иногда приходит раньше, чем закончится проверка, а самого поля в этот миг ещё нет.
  useEffect(() => { if (key && !busy) box.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true }); }, [key, busy]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (busy || !form) return;
    const none = form.fields.filter((f) => !values[f.id]?.trim()).map((f) => f.id);
    setEmpty(none);
    if (none.length) return box.current?.querySelector<HTMLElement>(`[data-field="${CSS.escape(none[0])}"] input`)?.focus();
    answer.mutate(false, { onSettled: () => setValues({}) });
  };
  const back = (form?.back || wait?.back) && !busy && <button type="button" className="btn" onClick={() => answer.mutate(true)}>{tr('Выбрать другой способ')}</button>;
  const lineOf = (f: LoginField): string | undefined => answer.error?.fields[f.id] ?? (empty.includes(f.id) ? tr('Заполните поле') : undefined);
  const fails = answer.error && !form?.fields.some((f) => answer.error!.fields[f.id]);
  const input = (f: LoginField) => {
    const bad = lineOf(f) ?? (form!.fields[0] === f && !values[f.id] ? form!.wrong : undefined);
    const more = <>{bad && <small className="form-error" role="alert">{bad}</small>}{f.hint && <small className="hint">{f.hint}</small>}</>;
    const put = (v: string) => { setValues({ ...values, [f.id]: v }); setEmpty(empty.filter((x) => x !== f.id)); };
    if (f.options) return <div key={f.id} className="input-field" data-field={f.id}><span>{f.name}</span><Radios label={f.name} value={values[f.id] ?? ''} options={f.options.map((o) => ({ value: o.id, label: o.name }))} onChange={put} />{more}</div>;
    return (
      <label key={f.id} className="input-field" data-field={f.id}>
        <span>{f.name}</span>
        <input className="input" type={TYPES[f.kind]} inputMode={f.kind === 'code' ? 'numeric' : undefined} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={500} value={values[f.id] ?? ''} onChange={(e) => put(e.target.value)} aria-invalid={!!bad || undefined} />
        {more}
      </label>
    );
  };
  return (
    <form ref={box} className="mail channel-parts" onSubmit={send}>
      {busy ? <p className="channel-busy" role="status"><span className="spinner" /> {tr('Проверяем. Обычно это несколько секунд…')}</p>
        : form ? <>{form.text && <p>{form.text}</p>}{form.fields.map(input)}</>
          : wait && <><p role="status">{wait.text}</p>{wait.code && <p className="channel-number">{wait.code}</p>}<p className="channel-busy"><span className="spinner" /> {tr('Ждём ответа с телефона…')}</p></>}
      {fails && <p className="form-error" role="alert">{answer.error!.message}</p>}
      {l.ends && <Ends at={l.ends} />}
      <div className="dialog-actions">
        <button type="button" className="btn channel-stop" disabled={stopping} onClick={onStop}>{tr('Остановить вход')}</button>
        {back}
        {form && !busy && <button type="submit" className="btn primary">{tr('Продолжить')}</button>}
      </div>
    </form>
  );
}
