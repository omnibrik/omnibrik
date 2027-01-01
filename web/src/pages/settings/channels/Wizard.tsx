// Мастер номера через мост: предупреждение и согласие, кому открыть, программа моста, код на экране. Тем же окном входят заново, когда номер вышел.
// Закрыть его можно на любом шаге: сделанное сохранено, и карточка номера продолжит с этого места.
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { AGREEMENTS, usualNumberRules, type LoginStep, type LoginView, type NumberView } from '@crm/shared/messengers';
import type { BridgeView } from '@crm/shared/upgrade/bridges';
import { api, useGet, useSend } from '../../../app/api';
import { useDirectory, useMe } from '../../../app/session';
import { Chips, Dialog, Loading, Picker, Radios } from '../../../ui/kit';
import { usePhone } from '../../../ui/media';
import { day, size } from '../system/words';
import { PAGE, type Kind } from './Account';
import { About, Going, useAskBridge, useBridges, useLook } from './Program';

type Step = 'warn' | 'who' | 'program' | 'code';
const NAMES = (): Record<Step, string> => ({ warn: tr('Чем вы рискуете'), who: tr('Кто увидит переписку'), program: tr('Программа моста'), code: tr('Код для телефона') });

function Warning({ b, onAgree }: { b: BridgeView; onAgree: () => void }) {
  const a = AGREEMENTS[b.channel];
  const [yes, setYes] = useState(false);
  /** Нажали «Дальше» без отметки. На телефоне кнопка видна всегда, а отметка бывает ниже края: серая кнопка не сказала бы, чего ей не хватает. */
  const [asked, setAsked] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  // После показа, а не по нажатию: слова под отметкой тоже должны поместиться над кнопкой.
  useEffect(() => { if (asked) { box.current?.focus({ preventScroll: true }); box.current?.scrollIntoView({ block: 'center' }); } }, [asked]);
  return (
    <form data-kept onSubmit={(e: FormEvent) => { e.preventDefault(); if (yes) onAgree(); else setAsked(asked + 1); }}>
      <div className="channel-risk">
        <p><TriangleAlert size={18} aria-hidden="true" /> <b>{tr(a.title)}</b></p>
        <p>{tr(a.text)}</p>
        <ul>{a.lines.map((x) => <li key={x}>{tr(x)}</li>)}</ul>
      </div>
      <About b={b} />
      <label className="toggle"><input ref={box} type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} aria-invalid={(asked > 0 && !yes) || undefined} /><span>{tr(a.confirm)}</span></label>
      {asked > 0 && !yes && <p className="form-error" role="alert">{tr('Поставьте отметку: без согласия номер не подключить')}</p>}
      <div className="dialog-actions"><button type="submit" className="btn primary">{tr('Дальше')}</button></div>
    </form>
  );
}

function Who({ channel, taken, onMade }: { channel: Kind; taken: string[]; onMade: (id: string) => void }) {
  const d = useDirectory();
  const [name, setName] = useState(taken.some((x) => x.toLowerCase() === channel.name.toLowerCase()) ? '' : channel.name);
  const [who, setWho] = useState<'some' | 'all'>('some');
  const [roleIds, setRoles] = useState<string[]>([]);
  const [teamIds, setTeams] = useState<string[]>([]);
  const [nobody, setNobody] = useState(false);
  const make = useSend(() => api.post<{ id: string }>('/channels/accounts', { channel: channel.id, name: name.trim(), data: usualNumberRules(), ...(who === 'some' ? { roleIds, teamIds } : {}) }), { refresh: PAGE, onDone: (r) => onMade(r.id) });
  const empty = who === 'some' && !roleIds.length && !teamIds.length;
  const wrong = make.error?.fields ?? {};
  return (
    <form className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (empty) return setNobody(true); if (!make.isPending) make.mutate(); }}>
      <label className="input-field"><span>{tr('Название для сотрудников')}</span><input className="input" required maxLength={80} placeholder={tr('Например, Отдел продаж')} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!wrong.name || undefined} />{wrong.name && <small className="form-error" role="alert">{wrong.name}</small>}</label>
      <Radios<'some' | 'all'> label={tr('Кто увидит переписку')} value={who} onChange={setWho}
        options={[
          { value: 'some', label: tr('Только выбранные роли и команды'), hint: tr('На номер приходят и личные сообщения, и коды от банков. Администратор видит всё') },
          { value: 'all', label: tr('Все, у кого есть «Входящие»') },
        ]}
        extra={{ some: (
          <>
            <div className="input-field"><span>{tr('Роли')}</span><Chips options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={roleIds} onChange={(v) => { setRoles(v); setNobody(false); }} /></div>
            {d.teams.length > 0 && <div className="input-field"><span>{tr('Команды')}</span><Picker multiple label={tr('Команды')} placeholder={tr('Не выбраны')} value={teamIds} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={(v) => { setTeams(v); setNobody(false); }} /></div>}
            {nobody && empty && <p className="form-error" role="alert">{tr('Выберите хотя бы одну роль или команду')}</p>}
          </>
        ) }} />
      <p className="hint">{tr('Исчезающие сообщения, звонки и отметку «прочитано» настроите потом: кнопка «Изменить» у этого номера.')}</p>
      {make.error && !wrong.name && <p className="form-error" role="alert">{make.error.message}</p>}
      <div className="dialog-actions"><button type="submit" className="btn primary" disabled={make.isPending || !name.trim()}>{tr('Дальше')}</button></div>
    </form>
  );
}

function Install({ b, problem }: { b: BridgeView; problem: string | null }) {
  const ask = useAskBridge(b.net);
  const look = useLook();
  const stands = b.version !== null;
  const r = b.next;
  return (
    <div className="mail channel-parts">
      {b.job ? <><Going job={b.job} /><p className="hint">{tr('Остальная CRM работает как обычно. Окно можно закрыть: служба доделает сама, а номер вы подключите кнопкой на его карточке.')}</p></> : (
        <>
          <p>{stands ? (b.state === 'off' ? tr('Программа моста стоит, но выключена.') : tr('Программа моста стоит, но сейчас не работает. Обычно она поднимается сама за минуту.')) : tr('CRM скачает её у авторов, сверит с версией, которую мы проверили, и запустит на вашем сервере. Обычно хватает пары минут.')}</p>
          {b.error && <p className="form-error" role="alert">{b.error}</p>}
          {!stands && (r ? <p className="hint">{[`${b.program.name} ${r.version}`, day(r.date), size(r.bytes)].join(', ')}</p> : <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{problem ?? tr('Проверенной версии для этого сервера сейчас нет. Загляните сюда позже.')}</span></p>)}
          <About b={b} />
          {ask.error && <p className="form-error" role="alert">{ask.error.message}</p>}
          <div className="dialog-actions">
            {stands ? <button type="button" className="btn primary" disabled={ask.isPending} onClick={() => ask.mutate({ do: b.state === 'off' ? 'start' : 'restart' })}>{b.state === 'off' ? tr('Включить') : tr('Запустить ещё раз')}</button>
              : r ? <button type="button" className="btn primary" disabled={ask.isPending} onClick={() => ask.mutate({ do: 'install', version: r.version })}>{b.error ? tr('Попробовать ещё раз') : tr('Поставить⟨программу⟩')}</button>
                : <button type="button" className="btn primary" disabled={look.isPending} onClick={() => look.mutate()}>{look.isPending ? tr('Проверяем…') : tr('Проверить ещё раз')}</button>}
          </div>
        </>
      )}
    </div>
  );
}

/** Сколько ещё действует код. Часы этого компьютера могут врать: тогда секунд не называем. */
function Left({ login: l }: { login: LoginView }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(timer); }, []);
  const s = l.until ? Math.ceil((Date.parse(l.until) - now) / 1000) : 0;
  const last = !!l.of && l.n === l.of;
  return (
    <p className="channel-left" role="timer">
      {l.n && l.of ? <b>{tr('Код {n} из {of}', { n: l.n, of: l.of })}</b> : null}
      <span>{s > 0 && s <= 90 ? (last ? tr('Это последний, действует ещё {n} с', { n: s }) : tr('Следующий появится через {n} с', { n: s })) : last ? tr('Это последний код') : tr('Сейчас появится следующий')}</span>
    </p>
  );
}
const GOING: LoginStep[] = ['starting', 'qr'];
const FAILS = (): Partial<Record<LoginStep, { title: string; text: string }>> => ({
  expired: { title: tr('Коды закончились'), text: tr('Так бывает, если не успеть. Возьмите телефон в руки и покажите новый код.') },
  passkey: { title: tr('Этот номер так не подключить'), text: tr('WhatsApp просит для него ключ доступа, а передать его отсюда нельзя. Подключите другой номер или этот же официально, через Meta.') },
  other: { title: tr('Это другой номер'), text: tr('В этом подключении раньше был другой номер, и переписки смешались бы. Войдите с прежнего номера, а этот подключите отдельно.') },
  failed: { title: tr('Подключить не получилось'), text: tr('Подождите минуту и покажите код ещё раз.') },
});

function Code({ id, n, onDone, onOfficial }: { id: string; n: NumberView; onDone: () => void; onOfficial?: () => void }) {
  const me = useMe();
  const d = useDirectory();
  const phone = usePhone();
  /** Код попросили в этом окне: прошлый вход, который закончился до него, не показываем. */
  const [began, setBegan] = useState(false);
  const [text, setText] = useState('');
  const personal = text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  const start = useSend(() => api.post(`/messengers/${id}/login`, { agree: AGREEMENTS[n.channel].version, ...(personal.length ? { personal } : {}) }), { refresh: ['/messengers'], onDone: () => setBegan(true) });
  const stop = useSend(() => api.del(`/messengers/${id}/login`), { refresh: ['/messengers'] });
  const going = !!n.login && GOING.includes(n.login.step);
  const login = going || began ? n.login : null;
  // Номер мог подключить и другой человек: тому, кто смотрит это же окно, показывать код уже незачем.
  const done = !going && (n.state === 'on' || login?.step === 'done');
  /** Кнопка «Показать код» исчезает вместе с фокусом: он переходит на сам код. */
  const code = useRef<HTMLDivElement>(null);
  const mine = began && going;
  useEffect(() => { if (mine) code.current?.focus(); }, [mine]);
  const fail = login ? FAILS()[login.step] : undefined;
  if (done) {
    return (
      <div className="mail channel-parts">
        <p className="channel-good" role="status"><CircleCheck size={18} aria-hidden="true" /> <b>{n.phone ? tr('Номер {phone} подключён', { phone: n.phone }) : tr('Номер подключён')}</b></p>
        {login?.why && <p>{login.why}</p>}
        <ul className="channel-lines">
          <li>{tr('Попросите кого-нибудь написать на него: диалог появится во «Входящих».')}</li>
          <li>{tr('Через несколько минут CRM получит контакты телефона. Кого из них не брать, отметьте кнопкой «Личное» у номера.')}</li>
          <li>{tr('Телефон не выключайте надолго: без сети дольше двух недель WhatsApp отключит CRM.')}</li>
        </ul>
        <div className="dialog-actions"><Link href="/inbox" className="btn">{tr('Открыть «Входящие»')}</Link><button type="button" className="btn primary" onClick={onDone}>{tr('Готово')}</button></div>
      </div>
    );
  }
  // Второй человек видит, что номер уже подключают, но не сам код: он открывает весь номер.
  const theirs = going && !login!.qr && login!.by !== me.id ? (d.user(login!.by)?.name ?? tr('другой администратор')) : null;
  const how = (
    <ol className="channel-steps">
      <li><h3>{tr('Откройте WhatsApp на телефоне с этим номером')}</h3></li>
      <li><h3>{tr('Найдите «Связанные устройства»')}</h3><p>{tr('На Android они под тремя точками вверху, на iPhone в «Настройках».')}</p></li>
      <li><h3>{tr('Нажмите «Привязка устройства» и наведите камеру на код')}</h3></li>
    </ol>
  );
  return (
    <form data-kept className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!start.isPending) start.mutate(); }}>
      {fail && <div className="channel-why" role="alert"><TriangleAlert size={16} aria-hidden="true" /><div><b>{fail.title}</b><p>{login!.why ?? fail.text}</p></div></div>}
      {phone && !going && <p className="mail-note">{tr('Код снимают камерой телефона, на котором стоит WhatsApp. Поэтому откройте эту страницу на другом экране, например на компьютере.')}</p>}
      {theirs ? <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{tr('Этот номер уже подключает {name}, и код виден только на том экране.', { name: theirs })}</span></p> : going ? (
        <div className="channel-code" ref={code} tabIndex={-1}>
          <div className="channel-qr" aria-busy={!login!.qr}>{login!.qr ? <img alt={tr('Код, который снимают камерой телефона')} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(login!.qr)}`} /> : <span className="spinner" />}</div>
          {login!.qr ? <Left login={login!} /> : <p className="channel-left" role="status">{tr('Просим код у WhatsApp…')}</p>}
        </div>
      ) : !n.phone && login?.step !== 'passkey' && (
        <label className="input-field">
          <span>{tr('Кого не брать с первой минуты, если нужно')}</span>
          <textarea className="input" rows={2} placeholder={tr('По номеру в строке')} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!!start.error?.fields.personal || undefined} />
          <small className="hint">{tr('Номера семьи и друзей, если они пишут сюда. WhatsApp не всегда называет номер собеседника: тогда чат появится, и его можно убрать кнопкой в самом диалоге.')}</small>
          {start.error?.fields.personal && <small className="form-error" role="alert">{start.error.fields.personal}</small>}
        </label>
      )}
      {!theirs && login?.step !== 'passkey' && how}
      {start.error && !theirs && !start.error.fields.personal && <p className="form-error" role="alert">{start.error.message}</p>}
      <div className="dialog-actions">
        {going ? <button type="button" className="btn" disabled={stop.isPending} onClick={() => stop.mutate()}>{tr('Остановить')}</button>
          : login?.step === 'passkey' ? <><button type="button" className="btn" onClick={onDone}>{tr('Закрыть')}</button>{onOfficial && <button type="button" className="btn primary" onClick={onOfficial}>{tr('Подключить официально')}</button>}</> : <button type="submit" className="btn primary" disabled={start.isPending}>{start.isPending ? tr('Просим код…') : fail ? tr('Показать новый код') : tr('Показать код')}</button>}
      </div>
    </form>
  );
}

/** Какой шаг идёт, решает то, что уже сделано. Поэтому с любого места можно уйти и вернуться. */
function Steps({ channel, id, n, b, problem, taken, onMade, onClose, onOfficial }: { channel: Kind; id: string | null; n: NumberView | null; b: BridgeView; problem: string | null; taken: string[]; onMade: (id: string) => void; onClose: () => void; onOfficial?: () => void }) {
  const [agreed, setAgreed] = useState(n?.agreed?.version === AGREEMENTS[channel.id].version);
  const step: Step = !agreed ? 'warn' : !id || !n ? 'who' : b.state !== 'on' ? 'program' : 'code';
  const [plan] = useState((): Step[] => [...(agreed ? [] : ['warn' as const]), ...(id ? [] : ['who' as const]), ...(b.state === 'on' ? [] : ['program' as const]), 'code']);
  const at = plan.indexOf(step);
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // Новый шаг называет себя тому, кто слушает экран, а клавиатура продолжает с его начала.
  useEffect(() => { if (first.current) first.current = false; else { title.current?.focus(); title.current?.closest('.dialog')?.scrollTo(0, 0); } }, [step]);
  const body: Record<Step, () => ReactNode> = {
    warn: () => <Warning b={b} onAgree={() => setAgreed(true)} />,
    who: () => (id ? <Loading /> : <Who channel={channel} taken={taken} onMade={onMade} />),
    program: () => <Install b={b} problem={problem} />,
    code: () => <Code id={id!} n={n!} onDone={onClose} onOfficial={onOfficial} />,
  };
  return (
    <>
      <h3 ref={title} tabIndex={-1} className="channel-step">{plan.length > 1 && at >= 0 && <small>{tr('Шаг {n} из {of}', { n: at + 1, of: plan.length })}</small>} {NAMES()[step]}</h3>
      {body[step]()}
    </>
  );
}

/** id: номер, который подключают дальше или в который входят заново. null: новый. onOfficial: открыть вместо этого официальный способ. */
export function NumberWizard({ channel, id, name, taken, onMade, onClose, onOfficial }: { channel: Kind; id: string | null; name?: string; taken: string[]; onMade: (id: string) => void; onClose: () => void; onOfficial?: () => void }) {
  const { data: page, error } = useBridges();
  // Код меняется раз в 20 секунд: ждать живого обновления, которое могло потеряться, некогда.
  const number = useGet<NumberView>(id ? `/messengers/${id}` : null, { refetchInterval: 3000 });
  const b = page?.bridges.find((x) => x.channel === channel.id);
  /** С чем открыли окно. Номер завели уже в нём: шаги остаются на месте, а не начинаются заново. */
  const [from] = useState(id);
  const off = page?.off?.text ?? channel.obstacle;
  const wrong = error ?? number.error;
  const close = () => {
    // Код с закрытого экрана больше не нужен: пока он действует, номер может открыть любой, кто его снял.
    if (id && number.data?.login?.qr) void api.del(`/messengers/${id}/login`).catch(() => {});
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={name ?? tr('Подключить: {name}', { name: channel.name })} about={tr('С обычного номера, неофициально')}>
      {off ? <p className="mail-warn" role="alert"><TriangleAlert size={16} /><span>{off}</span></p>
        : wrong ? <p className="form-error" role="alert">{wrong.message}</p>
          : !page || (from && !number.data) ? <Loading />
            : b ? <Steps channel={channel} id={id} n={number.data ?? null} b={b} problem={page.list.error} taken={taken} onMade={onMade} onClose={onClose} onOfficial={onOfficial} />
              : <p className="form-error" role="alert">{tr('Служба сервера ещё не рассказала о программе моста. Закройте окно и откройте его через минуту.')}</p>}
    </Dialog>
  );
}
