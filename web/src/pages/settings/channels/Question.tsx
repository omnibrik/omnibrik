// Что мост спрашивает при входе: имя и пароль, облачный пароль, код, подтверждение на телефоне, знаки с картинки, выбор из списка. Шаг рисуется по виду, а не по сети: слова приходят с сервера уже готовыми.
// Ответ живёт в этом поле и в одном запросе. В черновики, в адрес и в хранилище браузера он не попадает, а после отправки пароль и код из поля стёрты. Остаётся только имя: набирать его заново незачем.
import { Eye, EyeOff, TriangleAlert, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { LoginAnswer, LoginField, LoginForm, LoginView } from '@crm/shared/messengers';
import { api, useSend } from '../../../app/api';
import { IconButton, Radios } from '../../../ui/kit';
import { say } from '../../../ui/toast';

const TYPES: Record<LoginField['kind'], string> = { password: 'password', code: 'text', text: 'text', phone: 'tel', select: 'text', picture: 'text' };
type Values = Record<string, string>;
/** Что из набранного не тайна и подойдёт следующему шагу. */
const kept = (v: Values, form: LoginForm | undefined): Values => Object.fromEntries(Object.entries(v).filter(([id]) => form?.fields.some((f) => f.id === id && f.kind === 'text')));
/** Имя пишут и с «@», и с пробелом на конце. Сервис такого не поймёт и сочтёт попытку неудачной. Пароли и коды уходят как есть. */
const clean = (v: Values, form: LoginForm): Values => Object.fromEntries(form.fields.map((f) => [f.id, f.kind === 'text' ? v[f.id].trim().replace(/^@/, '') : v[f.id]]));

/** Чего не хватает ответу. Сервер проверяет то же самое. Пусто: годится. */
const lacks = (f: LoginField, x: string): string | undefined => (!x.trim() ? (f.options ? tr('Выберите вариант') : tr('Заполните поле')) : f.fits && !new RegExp(`^(?:${f.fits})$`).test(x) ? f.odd : undefined);

/** Сколько осталось на весь вход. Часы этого компьютера могут врать: тогда молчим. */
function Ends({ at }: { at: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const s = Math.ceil((Date.parse(at) - now) / 1000);
  return s > 0 && s <= 1800 ? <p className="channel-left" role="timer"><span>{s >= 60 ? tr('На весь вход осталось {n} {n|минута|минуты|минут}', { n: Math.round(s / 60) }) : tr('На весь вход осталось {n} с', { n: s })}</span></p> : null;
}
/** Знаки, которые нужно прочесть или прослушать. */
function Picture({ f }: { f: LoginField }) {
  const play = () => void new Audio(f.sound).play().catch(() => say(tr('Браузер не смог проиграть звук')));
  return (
    <div className="channel-picture">
      <img src={f.src} alt={tr('Картинка со знаками. Не разобрать? Нажмите «Прослушать», если такая кнопка есть')} />
      {f.sound && <button type="button" className="btn small" onClick={play}><Volume2 size={14} /> {tr('Прослушать')}</button>}
    </div>
  );
}

/** checks: что сказать, пока сервис думает дольше обычного. onStop: бросить вход. Кнопка стоит не там, где «Продолжить»: шаг сменяется сам, и палец, который шёл к одной, не должен попасть в другую. */
export function Question({ id, login: l, checks, stopping, onStop }: { id: string; login: LoginView; checks?: string; stopping: boolean; onStop: () => void }) {
  const [values, setValues] = useState<Values>({});
  /** Что не так с ответом, видно сразу: сервис засчитал бы это за неверную попытку. */
  const [odd, setOdd] = useState<Values>({});
  /** Пароль видно, пока человек сам этого хочет: лишняя ошибка здесь дорога. */
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  const { key, form, wait } = l;
  const answer = useSend((back: boolean) => api.post(`/messengers/${id}/login/step`, { key: key!, ...(back ? { back: true } : { values: clean(values, form!) }) } satisfies LoginAnswer), { refresh: ['/messengers'], shown: true });
  const busy = answer.isPending || l.step === 'sending';
  // Новый шаг: прежний ответ ему не подходит. Пока ответ проверяется, метки у шага нет.
  useEffect(() => { if (!key) return; setValues((v) => kept(v, form)); setOdd({}); answer.reset(); }, [key]);
  // Курсор уже стоит в первом пустом поле. Новый шаг иногда приходит раньше, чем закончится проверка, а самого поля в этот миг ещё нет.
  useEffect(() => { if (key && !busy) { const list = [...(box.current?.querySelectorAll<HTMLInputElement>('input') ?? [])]; (list.find((x) => x.type === 'radio' || !x.value) ?? list[0])?.focus({ preventScroll: true }); } }, [key, busy]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (busy || !form) return;
    const wrong = Object.fromEntries(form.fields.flatMap((f) => { const no = lacks(f, values[f.id] ?? ''); return no ? [[f.id, no]] : []; }));
    setOdd(wrong);
    const first = form.fields.find((f) => wrong[f.id]);
    if (first) return box.current?.querySelector<HTMLElement>(`[data-field="${CSS.escape(first.id)}"] input`)?.focus();
    setOpen(false);
    answer.mutate(false, { onSettled: () => setValues((v) => kept(v, form)) });
  };
  const back = (form?.back || wait?.back) && !busy && <button type="button" className="btn" onClick={() => answer.mutate(true)}>{tr('Другой способ')}</button>;
  const lineOf = (f: LoginField): string | undefined => answer.error?.fields[f.id] ?? odd[f.id];
  const fails = answer.error && !form?.fields.some((f) => answer.error!.fields[f.id]);
  /** Полей несколько, и какое из них неверно, сервис не говорит: причина стоит над всеми. */
  const whole = !!form?.wrong && form.fields.length > 1;
  const input = (f: LoginField) => {
    const bad = lineOf(f) ?? (!whole && form!.fields[0] === f && !values[f.id] ? form!.wrong : undefined);
    const more = <>{bad && <small className="form-error" role="alert">{bad}</small>}{f.hint && <small className="hint">{f.hint}</small>}</>;
    const put = (v: string) => { setValues({ ...values, [f.id]: v }); if (odd[f.id]) setOdd(Object.fromEntries(Object.entries(odd).filter(([x]) => x !== f.id))); };
    if (f.options) return <div key={f.id} className="input-field" data-field={f.id}><span>{f.name}</span><Radios label={f.name} value={values[f.id] ?? ''} options={f.options.map((o) => ({ value: o.id, label: o.name, ...(o.theirs ? { hint: tr('Это слова самого сервиса, CRM их не переводит') } : {}) }))} onChange={put} />{more}</div>;
    const secret = f.kind === 'password';
    const at = `login-${f.id}`;
    const field = <input id={at} className="input" type={secret && open ? 'text' : TYPES[f.kind]} inputMode={f.kind === 'code' ? 'numeric' : undefined} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={500} value={values[f.id] ?? ''} onChange={(e) => put(e.target.value)} aria-invalid={!!bad || (whole && !values[f.id]) || undefined} />;
    return (
      <div key={f.id} className="input-field" data-field={f.id}>
        <span><label htmlFor={at}>{f.name}</label></span>
        {f.src && <Picture f={f} />}
        {secret ? <span className="channel-secret">{field}<IconButton label={open ? tr('Скрыть то, что набрано') : tr('Показать то, что набрано')} side="left" onClick={() => setOpen(!open)}>{open ? <EyeOff size={16} /> : <Eye size={16} />}</IconButton></span> : field}
        {more}
      </div>
    );
  };
  return (
    <form ref={box} className="mail channel-parts" onSubmit={send}>
      {busy ? <p className="channel-busy" role="status"><span className="spinner" /> {checks ?? tr('Проверяем. Обычно это несколько секунд…')}</p>
        : form ? <>{whole && <div className="channel-why" role="alert"><TriangleAlert size={16} aria-hidden="true" /><p>{form.wrong}</p></div>}{form.text && !whole && <p>{form.text}</p>}{form.fields.map(input)}</>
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
