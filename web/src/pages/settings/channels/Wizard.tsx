// Мастер подключения через мост: предупреждение и согласие, кому открыть, ключи, если они нужны этой сети, программа моста, вход: код на экране или имя с паролем, и то, о чём мост спросит потом. Тем же окном входят заново, когда аккаунт вышел.
// Закрыть его можно на любом шаге: сделанное сохранено, и карточка подключения продолжит с этого места.
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { AGREEMENTS, LOGIN_GOING, type LoginView, type NumberView } from '@crm/shared/messengers';
import type { BridgeView } from '@crm/shared/upgrade/bridges';
import { api, useGet, useSend } from '../../../app/api';
import { useDirectory, useMe } from '../../../app/session';
import { Chips, Dialog, Loading, Picker, Radios, type Asks } from '../../../ui/kit';
import { usePhone } from '../../../ui/media';
import { say } from '../../../ui/toast';
import { day, size } from '../system/words';
import { PAGE, Unseen, type Kind } from './Account';
import { KeysForm } from './Keys';
import { nothingToInstall } from './later';
import { accountName, netWords, oddPerson, restOf, rulesOf, startOf } from './nets';
import { About, Going, HelpOn, Room, useAskBridge, useBridges, useLook } from './Program';
import { Question } from './Question';

type Step = 'warn' | 'who' | 'keys' | 'program' | 'code';
const names = (channel: string): Record<Step, string> => ({ warn: tr('Чем вы рискуете'), who: tr('Кто увидит переписку'), keys: tr('Ключи Телеграма'), program: tr('Программа моста'), code: netWords(channel).entry?.title ?? tr('Код для телефона') });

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
      {asked > 0 && !yes && <p className="form-error" role="alert">{netWords(b.channel).agreeFirst}</p>}
      <div className="dialog-actions"><button type="submit" className="btn primary">{tr('Дальше')}</button></div>
    </form>
  );
}

function Who({ channel, taken, onMade }: { channel: Kind; taken: string[]; onMade: (id: string) => void }) {
  const d = useDirectory();
  const words = netWords(channel.id);
  const [name, setName] = useState(taken.some((x) => x.toLowerCase() === channel.name.toLowerCase()) ? '' : channel.name);
  const [who, setWho] = useState<'some' | 'all'>('some');
  const [roleIds, setRoles] = useState<string[]>([]);
  const [teamIds, setTeams] = useState<string[]>([]);
  const [nobody, setNobody] = useState(false);
  const make = useSend(async () => {
    const made = await api.post<{ id: string }>('/channels/accounts', { channel: channel.id, name: name.trim(), data: rulesOf(channel.id), ...startOf(channel.id), ...(who === 'some' ? { roleIds, teamIds } : {}) });
    // Согласие записываем сразу: окно закроют, пока ставится программа, и второй раз о риске не спросим. Не записалось: спросим снова, и только.
    await api.post(`/messengers/${made.id}/agree`, { agree: AGREEMENTS[channel.id].version }).catch(() => {});
    return made;
  }, { refresh: PAGE, shown: true, onDone: (r) => onMade(r.id) });
  const empty = who === 'some' && !roleIds.length && !teamIds.length;
  const wrong = make.error?.fields ?? {};
  return (
    <form className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (empty) return setNobody(true); if (!make.isPending) make.mutate(); }}>
      <label className="input-field"><span>{tr('Название для сотрудников')}</span><input className="input" required maxLength={80} placeholder={tr('Например, Отдел продаж')} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!wrong.name || undefined} />{wrong.name && <small className="form-error" role="alert">{wrong.name}</small>}</label>
      <Radios<'some' | 'all'> label={tr('Кто увидит переписку')} value={who} onChange={setWho}
        options={[
          { value: 'some', label: tr('Только выбранные роли и команды'), hint: words.whoHint },
          { value: 'all', label: tr('Все, у кого есть «Входящие»') },
        ]}
        extra={{ some: (
          <>
            <div className="input-field"><span>{tr('Роли')}</span><Chips label={tr('Роли')} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={roleIds} onChange={(v) => { setRoles(v); setNobody(false); }} /></div>
            {d.teams.length > 0 && <div className="input-field"><span>{tr('Команды')}</span><Picker multiple label={tr('Команды')} placeholder={tr('Не выбраны')} value={teamIds} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={(v) => { setTeams(v); setNobody(false); }} /></div>}
            {nobody && empty && <p className="form-error" role="alert">{tr('Выберите хотя бы одну роль или команду')}</p>}
            <Unseen roleIds={roleIds} teamIds={teamIds} />
          </>
        ) }} />
      <p className="hint">{words.later}</p>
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
      {b.job ? <><Going job={b.job} /><p className="hint">{netWords(b.channel).installing}</p></> : (
        <>
          <p>{stands ? (b.state === 'off' ? tr('Программа моста стоит, но выключена.') : tr('Программа моста стоит, но сейчас не работает. Обычно она поднимается сама за минуту.')) : tr('CRM скачает её у авторов, сверит с версией, которую мы проверили, и запустит на вашем сервере. Обычно хватает пары минут.')}</p>
          {b.error && <><p className="form-error" role="alert">{b.error}</p><HelpOn channel={b.channel} /></>}
          {!stands && (r ? <p className="hint">{[`${b.program.name} ${r.version}`, day(r.date), size(r.bytes)].join(', ')}</p> : <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{problem ?? tr('Проверенной версии для этого сервера сейчас нет. Загляните сюда позже.')}</span></p>)}
          <Room b={b} />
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

/** Сколько ещё действует код. Часы этого компьютера могут врать: тогда секунд не называем. turns: сколько кодов ещё будет, мост этой сети не говорит. */
function Left({ login: l, turns }: { login: LoginView; turns?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(timer); }, []);
  const s = l.until ? Math.ceil((Date.parse(l.until) - now) / 1000) : 0;
  const last = !!l.of && l.n === l.of;
  if (!l.of && turns) return <p className="channel-left"><span>{turns}</span></p>;
  return (
    <p className="channel-left" role="timer">
      {l.n && l.of ? <b>{tr('Код {n} из {of}', { n: l.n, of: l.of })}</b> : null}
      <span>{s > 0 && s <= 90 ? (last ? tr('Это последний, действует ещё {n} с', { n: s }) : tr('Следующий появится через {n} с', { n: s })) : last ? tr('Это последний код') : tr('Сейчас появится следующий')}</span>
    </p>
  );
}

/** began: вход начали в этом окне или оно застало его на ходу. Прошлый, который закончился до него, не показываем. */
function Code({ id, n, began, onBegin, onDone, onKeys, onOfficial }: { id: string; n: NumberView; began: boolean; onBegin: () => void; onDone: () => void; onKeys: () => void; onOfficial?: () => void }) {
  const me = useMe();
  const d = useDirectory();
  const phone = usePhone();
  const words = netWords(n.channel);
  const { entry } = words;
  const rest = restOf(n);
  const [text, setText] = useState('');
  const personal = text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  const [odd, setOdd] = useState<string | null>(null);
  const start = useSend(() => api.post(`/messengers/${id}/login`, { agree: AGREEMENTS[n.channel].version, ...(personal.length ? { personal } : {}) }), { refresh: ['/messengers'], shown: true, onDone: onBegin });
  const wrong = odd ?? start.error?.fields.personal;
  const stop = useSend(() => api.del(`/messengers/${id}/login`), { refresh: ['/messengers'] });
  const going = !!n.login && LOGIN_GOING.includes(n.login.step);
  const login = going || began ? n.login : null;
  // Номер мог подключить и другой человек: тому, кто смотрит это же окно, показывать код уже незачем.
  const done = !going && (n.state === 'on' || login?.step === 'done');
  /** Кнопка «Показать код» исчезает вместе с фокусом: он переходит на сам код. */
  const code = useRef<HTMLDivElement>(null);
  const mine = began && going;
  useEffect(() => { if (mine) code.current?.focus(); }, [mine]);
  const fail = login && !going && login.step !== 'done' && login.step !== 'canceled' ? (words.fails[login.step] ?? words.fails.failed) : undefined;
  /** Причина уже говорит, до какого времени вход закрыт: второй раз об этом не пишем. */
  const told = !!fail && login?.retry === 'rest';
  /** Сейчас вход не пройти: нужно подождать или сделать что-то в телефоне. Торопить человека кнопкой незачем. */
  const stuck = !!entry && (!!rest || (!going && (login?.step === 'unsupported' || login?.retry === 'later' || told)));
  if (done) {
    return (
      <div className="mail channel-parts">
        <p className="channel-good" role="status"><CircleCheck size={18} aria-hidden="true" /> <b>{words.done(accountName(n))}</b></p>
        {login?.why && <p>{login.why}</p>}
        <ul className="channel-lines">{words.after.map((x) => <li key={x}>{x}</li>)}</ul>
        <div className="dialog-actions"><Link href="/inbox" className="btn">{tr('Открыть «Входящие»')}</Link><button type="button" className="btn primary" onClick={onDone}>{tr('Готово')}</button></div>
      </div>
    );
  }
  // Мост спрашивает: имя и пароль, код, подтверждение.
  if (going && login!.by === me.id && (login!.step === 'form' || login!.step === 'wait' || login!.step === 'sending')) return <Question id={id} login={login!} checks={words.checks} stopping={stop.isPending} onStop={() => stop.mutate()} />;
  // Второй человек видит, что номер уже подключают, но не сам код: он открывает весь номер.
  const theirs = going && !login!.qr && login!.by !== me.id ? (d.user(login!.by)?.name ?? tr('другой администратор')) : null;
  const how = <ol className="channel-steps">{words.scan.map((x) => <li key={x.title}><h3>{x.title}</h3>{x.text && <p>{x.text}</p>}</li>)}</ol>;
  return (
    <form data-kept className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (start.isPending || rest) return; const bad = oddPerson(n.channel, personal); setOdd(bad); if (!bad) start.mutate(); }}>
      {fail && <div className="channel-why" role="alert"><TriangleAlert size={16} aria-hidden="true" /><div><b>{fail.title}</b><p>{login!.why ?? fail.text}</p>{entry && !stuck && login!.retry !== 'free' && <p>{entry.again}</p>}</div></div>}
      {began && login?.step === 'canceled' && <p className="mail-note" role="status">{tr('Вход остановлен.')}</p>}
      {rest && !going && !told && <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{tr('До {time} CRM новых попыток не делает: {name} может принять их за взлом. Потом войдите снова.', { time: rest, name: words.name })}</span></p>}
      {phone && !going && words.otherScreen && <p className="mail-note">{words.otherScreen}</p>}
      {entry && !going && !fail && <ul className="channel-lines">{entry.need.map((x) => <li key={x}>{x}</li>)}</ul>}
      {theirs ? <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{words.theirs(theirs)}</span></p> : going && entry ? <p className="channel-busy" role="status"><span className="spinner" /> {words.asks}</p> : going ? (
        <div className="channel-code" ref={code} tabIndex={-1}>
          <div className="channel-qr" aria-busy={!login!.qr}>{login!.qr ? <img alt={tr('Код, который снимают камерой телефона')} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(login!.qr)}`} /> : <span className="spinner" />}</div>
          {login!.qr ? <Left login={login!} turns={words.turns} /> : <p className="channel-left" role="status">{words.asks}</p>}
        </div>
      ) : !accountName(n) && login?.step !== 'passkey' && !(entry && (fail || rest)) && (
        <label className="input-field">
          <span>{tr('Кого не брать с первой минуты, если нужно')}</span>
          <textarea className="input" rows={2} placeholder={words.skipLine} value={text} onChange={(e) => { setText(e.target.value); setOdd(null); }} aria-invalid={!!wrong || undefined} />
          <small className="hint">{words.skipHint}</small>
          {wrong && <small className="form-error" role="alert">{wrong}</small>}
        </label>
      )}
      {!theirs && !entry && login?.step !== 'passkey' && how}
      {start.error && !theirs && !start.error.fields.personal && <p className="form-error" role="alert">{start.error.message}</p>}
      <div className="dialog-actions">
        {going ? <button type="button" className="btn channel-stop" disabled={stop.isPending} onClick={() => stop.mutate()}>{tr('Остановить')}</button>
          : login?.step === 'passkey' ? <><button type="button" className="btn" onClick={onDone}>{tr('Закрыть')}</button>{onOfficial && <button type="button" className="btn primary" onClick={onOfficial}>{tr('Подключить официально')}</button>}</> : <>{login?.fix === 'keys' && <button type="button" className="btn" onClick={onKeys}>{tr('Исправить ключи')}</button>}{stuck && <button type="button" className="btn primary channel-after" onClick={onDone}>{tr('Закрыть')}</button>}<button type="submit" className={stuck ? 'btn' : 'btn primary'} disabled={start.isPending || !!rest}>{entry ? (start.isPending ? words.asks : fail ? tr('Попробовать ещё раз') : tr('Дальше')) : start.isPending ? tr('Просим код…') : login?.fix ? tr('Попробовать ещё раз') : fail ? tr('Показать новый код') : tr('Показать код')}</button></>}
      </div>
    </form>
  );
}

/** Какой шаг идёт, решает то, что уже сделано. Поэтому с любого места можно уйти и вернуться. */
function Steps({ channel, id, n, b, problem, taken, onMade, onClose, onOfficial }: { channel: Kind; id: string | null; n: NumberView | null; b: BridgeView; problem: string | null; taken: string[]; onMade: (id: string) => void; onClose: () => void; onOfficial?: () => void }) {
  const me = useMe();
  const [agreed, setAgreed] = useState(n?.agreed?.version === AGREEMENTS[channel.id].version);
  /** Ключи не подошли: вернулись их исправить. */
  const [fixing, setFixing] = useState(false);
  const [began, setBegan] = useState(false);
  // Ставить пока нечего: сначала говорим об этом. Соглашаться с риском, выбирать роли и идти за ключами рано.
  const early = nothingToInstall(b);
  const step: Step = early ? 'program' : !agreed ? 'warn' : !id || !n ? 'who' : fixing || b.app === null ? 'keys' : b.state !== 'on' ? 'program' : 'code';
  const [plan] = useState((): Step[] => [...(agreed ? [] : ['warn' as const]), ...(id ? [] : ['who' as const]), ...(b.app === null ? ['keys' as const] : []), ...(b.state === 'on' ? [] : ['program' as const]), 'code']);
  const at = plan.indexOf(step);
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // Новый шаг называет себя тому, кто слушает экран, а клавиатура продолжает с его начала.
  useEffect(() => { if (first.current) first.current = false; else { title.current?.focus(); title.current?.closest('.dialog')?.scrollTo(0, 0); } }, [step]);
  const body: Record<Step, () => ReactNode> = {
    warn: () => <Warning b={b} onAgree={() => setAgreed(true)} />,
    who: () => (id ? <Loading /> : <Who channel={channel} taken={taken} onMade={onMade} />),
    keys: () => <KeysForm b={b} again={!!b.app} onDone={() => { setFixing(false); setBegan(false); }} onBack={fixing ? () => setFixing(false) : undefined} />,
    program: () => <Install b={b} problem={problem} />,
    code: () => <Code id={id!} n={n!} began={began} onBegin={() => setBegan(true)} onDone={onClose} onKeys={() => setFixing(true)} onOfficial={onOfficial} />,
  };
  /** Последний шаг может смениться вопросом моста: заголовок называет то, что на экране сейчас. */
  const l = step === 'code' && n?.login?.by === me.id ? n.login : null;
  /** Окно открыли заново, когда вход уже шёл (например, обновили страницу): чем он кончится, нужно сказать и здесь. */
  const mine = !!l && LOGIN_GOING.includes(l.step);
  useEffect(() => { if (mine) setBegan(true); }, [mine]);
  const name = step === 'code' && n?.state === 'on' ? tr('Готово') : l?.step === 'form' && l.form ? l.form.title : l?.step === 'wait' || l?.step === 'sending' ? tr('Подтверждение входа') : names(channel.id)[step];
  return (
    <>
      <h3 ref={title} tabIndex={-1} className="channel-step">{!early && plan.length > 1 && at >= 0 && <small>{tr('Шаг {n} из {of}', { n: at + 1, of: plan.length })}</small>} {name}</h3>
      {body[step]()}
    </>
  );
}

/** id: номер, который подключают дальше или в который входят заново. null: новый. onOfficial: открыть вместо этого официальный способ. */
export function NumberWizard({ channel, id, name, taken, onMade, onClose, onOfficial }: { channel: Kind; id: string | null; name?: string; taken: string[]; onMade: (id: string) => void; onClose: () => void; onOfficial?: () => void }) {
  const me = useMe();
  const { data: page, error } = useBridges();
  // Код меняется раз в 20 секунд: ждать живого обновления, которое могло потеряться, некогда.
  const number = useGet<NumberView>(id ? `/messengers/${id}` : null, { refetchInterval: 3000 });
  const b = page?.bridges.find((x) => x.channel === channel.id);
  /** С чем открыли окно. Номер завели уже в нём: шаги остаются на месте, а не начинаются заново. */
  const [from] = useState(id);
  const off = page?.off?.text ?? channel.obstacle;
  const wrong = error ?? number.error;
  const words = netWords(channel.id);
  const l = number.data?.login;
  const mine = l?.by === me.id ? l : null;
  /** Мост задаёт вопросы этому человеку, и за ответом он идёт в телефон: случайный щелчок вход оборвать не должен. */
  const asked = mine?.step === 'form' || mine?.step === 'wait' || mine?.step === 'sending';
  /** Имя с паролем ещё не отправили, или они не подошли: прерывать пока нечего. */
  const fresh = mine?.step === 'form' && !!mine.form?.fields.some((f) => f.kind === 'text');
  const asks: Asks | undefined = asked && !fresh ? { title: tr('Остановить вход?'), text: words.stop ?? tr('Начинать придётся заново, с нового кода.'), stay: tr('Продолжить вход'), leave: tr('Остановить вход') } : undefined;
  const close = () => {
    // Код с закрытого экрана больше не нужен: пока он действует, номер может открыть любой, кто его снял. Вопросы входа без этого окна тоже задать некому.
    if (id && mine && (mine.qr || asked)) {
      void api.del(`/messengers/${id}/login`).catch(() => {});
      if (asks) say(tr('Вход остановлен.'));
    }
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={name ?? tr('Подключить: {name}', { name: channel.name })} about={words.about} firm={asked} asks={asks}>
      {off ? <p className="mail-warn" role="alert"><TriangleAlert size={16} /><span>{off}</span></p>
        : wrong ? <p className="form-error" role="alert">{wrong.message}</p>
          : !page || (from && !number.data) ? <Loading />
            : b ? <Steps channel={channel} id={id} n={number.data ?? null} b={b} problem={page.list.error} taken={taken} onMade={onMade} onClose={onClose} onOfficial={onOfficial} />
              : <p className="form-error" role="alert">{tr('Служба сервера ещё не рассказала о программе моста. Закройте окно и откройте его через минуту.')}</p>}
    </Dialog>
  );
}
