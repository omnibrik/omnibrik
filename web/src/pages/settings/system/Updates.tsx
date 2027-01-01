import { BookOpen, Check, CircleArrowUp, CircleCheck, ExternalLink, History, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { BACKUP_KINDS, JOB_STAGES, keptBackups, STAGES, TOUCHES, type ReleaseView, type SystemView } from '@crm/shared/upgrade/system';
import { api, useGet, useSend } from '../../../app/api';
import { useUnsaved } from '../../../app/leave';
import { ConfirmButton, Dialog, Loading, Pill, Radios } from '../../../ui/kit';
import { rich } from '../../../ui/rich';
import { ChoiceGroupList } from '../Choices';
import { ReleaseNews } from './News';
import { UpdateDialog } from './UpdateDialog';
import { UploadRelease } from './upload';
import { day, size, when } from './words';

/** Строка под версией складывается из частей, а начинается с большой буквы. */
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Job = NonNullable<SystemView['job']>;
type Copy = SystemView['backups'][number];
type AskBody = { kind: 'backup' | 'rehearse' | 'update' | 'restore' | 'back'; version?: string; backup?: string; night?: boolean };
const useAsk = (done?: string) => useSend((b: AskBody) => api.post('/system/asks', b), { refresh: ['/system'], done });

/** Кнопка с окном, где сказано, что сейчас будет. Красная только там, где что-то пропадёт. */
function Act({ children, title, confirm, className = 'btn', danger, disabled, onConfirm, about }: { children: ReactNode; title: string; about: ReactNode; confirm: string; className?: string; danger?: boolean; disabled?: boolean; onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>{children}</button>
      {open && (
        <Dialog open onOpenChange={setOpen} title={title}>
          <div className="sys-about">{about}</div>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setOpen(false)}>{tr('Отмена')}</button>
            <button type="button" className={danger ? 'btn danger' : 'btn primary'} onClick={() => { setOpen(false); onConfirm(); }}>{confirm}</button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Как обновить там, где кнопкой нельзя: человек всё равно знает, что делать. */
const ByHand = ({ r, off }: { r: ReleaseView; off: SystemView['off'] }) => (
  <div className="sys-hand">
    <p>{r.other ? tr('Кнопкой эту версию здесь не поставить: её файл собран для {their}, а этот сервер {ours}.', r.other) : off === 'tools' ? tr('Кнопки «Обновить» здесь пока нет: на сервере не хватает программ pg_dump и pg_restore. Без них не сделать копию, а без копии система себя не обновляет.') : tr('Кнопки «Обновить» здесь пока нет: CRM запущена без службы обновлений.')} {tr('Порядок обновления руками описан в справке.')}</p>
    <div className="sys-actions">
      <Link className="btn" href="/help/docker"><BookOpen size={16} aria-hidden="true" /> {tr('Как обновить руками')}</Link>
      {r.page && <a className="btn" href={r.page} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden="true" /> {tr('Выпуск на GitHub')}</a>}
    </div>
  </div>
);
function Release({ s, busy, onUpdate }: { s: SystemView; busy: boolean; onUpdate: () => void }) {
  const r = s.release!;
  const ask = useAsk();
  return (
    <section className="panel sys-release" aria-label={tr('Новая версия')}>
      <header>
        <h2>{tr('Вышла версия {version}', { version: r.version })}</h2>
        {r.care ? <Pill color="orange">{tr('Требует внимания')}</Pill> : r.fix ? <Pill color="green">{tr('Только исправления')}</Pill> : null}
      </header>
      <p className="hint">{[day(r.date), size(r.bytes), r.ready && tr('файл уже на сервере')].filter(Boolean).join(' · ')}</p>
      <ReleaseNews r={r} />
      {s.managed && !r.other ? (
        <div className="sys-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={onUpdate}><CircleArrowUp size={16} aria-hidden="true" /> {tr('Обновить⟨до новой версии⟩')}</button>
          <button type="button" className="btn" disabled={busy || ask.isPending} onClick={() => ask.mutate({ kind: 'rehearse', version: r.version })}>{tr('Только отрепетировать')}</button>
        </div>
      ) : <ByHand r={r} off={s.off} />}
    </section>
  );
}

const jobName = (j: Job) => (j.kind === 'update' ? tr('Обновление до версии {version}', { version: j.to }) : j.kind === 'rehearse' ? tr('Репетиция обновления до версии {version}', { version: j.to }) : j.kind === 'restore' ? tr('Восстановление из копии') : tr('Резервная копия'));
const RESULTS = () => ({ ok: tr('Готово'), failed: tr('Не получилось, рабочую систему не трогали'), undone: tr('Не получилось, система возвращена как была'), broken: tr('Нужен человек на сервере') });

function Going({ j }: { j: Job }) {
  const steps = JOB_STAGES[j.kind];
  const at = steps.indexOf(j.stage);
  const later = steps.slice(at).includes(TOUCHES);
  return (
    <section className="panel sys-going" aria-live="polite" aria-label={tr('Что делает служба')}>
      <h2>{jobName(j)}</h2>
      <ol>
        {steps.map((s, i) => <li key={s} data-state={i < at ? 'done' : i === at ? 'now' : undefined}><i aria-hidden="true">{i < at ? <Check size={14} /> : i === at ? <span className="spinner" /> : i + 1}</i><span>{STAGES[s]}</span></li>)}
      </ol>
      <p className="hint">{later ? tr('Пока можно работать. Перед переходом вход закроется на несколько минут, страница откроется сама.') : tr('Работать можно как обычно.')}</p>
    </section>
  );
}
function Finished({ j }: { j: Job }) {
  const ok = j.result === 'ok';
  return (
    <details className="sys-done" data-bad={!ok || undefined}>
      <summary>
        {ok ? <CircleCheck size={18} aria-hidden="true" /> : <TriangleAlert size={18} aria-hidden="true" />}
        <span><b>{jobName(j)}</b><small>{RESULTS()[j.result!]} · {when(j.finishedAt ?? j.startedAt)}{j.by ? ` · ${j.by}` : ''}</small></span>
      </summary>
      <div>
        {j.error && <p>{j.error}</p>}
        {j.report && <ul>{j.report.map((x) => <li key={x.text} data-bad={!x.ok || undefined}>{x.ok ? <Check size={15} aria-label={tr('Сошлось')} /> : <X size={15} aria-label={tr('Не сошлось')} />} <span>{x.text}</span></li>)}</ul>}
        {!j.error && !j.report && <p className="hint">{tr('Подробностей нет.')}</p>}
      </div>
    </details>
  );
}

function Waiting({ s }: { s: SystemView }) {
  const cancel = useSend((id: string) => api.del(`/system/asks/${id}`), { refresh: ['/system'], done: tr('Отменено') });
  const names = { backup: tr('Резервная копия'), rehearse: tr('Репетиция обновления'), update: tr('Обновление'), restore: tr('Восстановление из копии'), forget: tr('Удаление копии') };
  const list = s.asks.filter((a) => a.kind !== 'forget' || a.state !== 'done');
  if (!list.length) return null;
  return (
    <ul className="panel sys-list">
      {list.map((a) => {
        const name = `${names[a.kind]}${a.version ? `: ${a.version}` : ''}`;
        const later = Date.parse(a.at) > Date.now() + 60_000;
        return (
          <li key={a.id} data-bad={!!a.error || undefined}>
            <div><b>{name}</b><small>{a.error ?? (a.state === 'loading' ? tr('Скачиваем файл выпуска') : a.state === 'sent' ? tr('Служба вот-вот начнёт') : later ? tr('Начнётся {at}', { at: when(a.at) }) : tr('Сейчас начнётся'))}</small></div>
            {(a.state === 'waiting' || a.state === 'loading') && <button type="button" className="btn" disabled={cancel.isPending} onClick={() => cancel.mutate(a.id)}>{tr('Отменить')}</button>}
          </li>
        );
      })}
    </ul>
  );
}

const lost = (x: { requests: number; rows: number; operations: number } | null) => (!x || x.requests + x.rows + x.operations === 0 ? tr('С тех пор новых заявок, строк и операций не появилось.') : tr('С тех пор появилось: {requests} {requests|заявка|заявки|заявок}, {rows} {rows|строка|строки|строк}, {operations} {operations|операция|операции|операций}. Они исчезнут из системы и останутся только в копии.', x));

function Copies({ s, busy }: { s: SystemView; busy: boolean }) {
  const ask = useAsk();
  const drop = useSend((id: string) => api.del(`/system/backups/${id}`), { refresh: ['/system'], done: tr('Служба удалит копию через минуту') });
  const [all, setAll] = useState(false);
  const kept = keptBackups(s.backups, s.previous?.backup);
  const facts = (b: Copy) => [tr(BACKUP_KINDS[b.kind]), b.version !== '0.0.0' && tr('версия {version}', { version: b.version }), size(b.bytes), b.tried ? b.tried.ok && tr('проверена восстановлением') : tr('не проверялась'), b.away?.ok && tr('есть и на втором месте')].filter(Boolean).join(' · ');
  const bad = (b: Copy) => [b.tried?.ok === false && tr('Не восстановилась: {why}', { why: b.tried.error ?? '' }), b.away?.ok === false && tr('На второе место не ушла: {why}', { why: b.away.error ?? '' })].filter(Boolean).join('. ');
  return (
    <section>
      <div className="sys-head"><h2>{tr('Резервные копии')}</h2><button type="button" className="btn" disabled={busy || ask.isPending} onClick={() => ask.mutate({ kind: 'backup' })}>{tr('Сделать копию сейчас')}</button></div>
      <p className="hint">{tr('Внутри всё: база, файлы и ключ, которым зашифрованы пароли от сервисов. Поэтому скачать копию отсюда нельзя, её забирает хозяин сервера.')}</p>
      {s.backups.length === 0 ? <p className="hint">{tr('Копий ещё нет. Первая появится этой ночью.')}</p> : (
        <ul className="panel sys-list">
          {(all ? s.backups : s.backups.slice(0, 3)).map((b) => (
            <li key={b.id}>
              <div><b>{when(b.at)}</b><small>{facts(b)}</small>{bad(b) && <small className="sys-bad">{bad(b)}</small>}</div>
              <span className="sys-buttons">
                {s.mayRestore && <Act danger title={tr('Вернуть систему на {at}?', { at: when(b.at) })} confirm={tr('Восстановить')} disabled={busy || ask.isPending || b.tried?.ok === false} onConfirm={() => ask.mutate({ kind: 'restore', backup: b.id })}
                  about={<><p>{tr('Всё, что сделали после этой копии, исчезнет из системы. Нынешнее состояние сохранится отдельной копией, к нему можно будет вернуться.')}</p><p>{tr('Вход закроется на несколько минут, потом всем придётся войти заново.')}</p><p>{tr('Нужна одна удалённая строка или база? Она в корзине, восстанавливать всю систему не нужно.')}</p></>}>{tr('Восстановить')}</Act>}
                {!kept.includes(b.id) && <ConfirmButton title={tr('Удалить копию?')} text={tr('Копию от {at} вернуть будет нельзя.', { at: when(b.at) })} confirm={tr('Удалить')} disabled={drop.isPending} onConfirm={() => drop.mutate(b.id)}>{tr('Удалить')}</ConfirmButton>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!s.mayRestore && s.backups.length > 0 && <p className="hint">{tr('Восстанавливает систему из копии администратор: вместе с данными возвращаются прежние роли и пароли.')}</p>}
      {!all && s.backups.length > 3 && <button type="button" className="link sys-more" onClick={() => setAll(true)}>{tr('Показать все: {n}', { n: s.backups.length })}</button>}
    </section>
  );
}

type Place = 'github' | 'own' | 'none';
/** Страница нового ключа на GitHub: владелец, срок и право в ней уже выбраны. Хранилище заранее не указать, его отмечает человек. */
const tokenPage = (repo: string) => `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: 'CRM', target_name: repo.split('/')[0], expires_in: '366', contents: 'read' })}`;
/** Ключ к закрытому хранилищу. Показать его потом нельзя: можно только убрать или вписать другой. */
function Token({ s }: { s: SystemView }) {
  const [text, setText] = useState('');
  const save = useSend((token: string | null) => api.put('/settings/system', { token }), { refresh: ['/system'], done: tr('Сохранено'), onDone: () => setText('') });
  useUnsaved(!!text.trim());
  if (s.token) return <p className="sys-token">{tr('Ключ доступа к хранилищу вписан.')} <button type="button" className="link" disabled={save.isPending} onClick={() => save.mutate(null)}>{tr('Убрать')}</button></p>;
  return (
    <details className="sys-token">
      <summary>{tr('Хранилище закрыто? Впишите ключ доступа')}</summary>
      <form className="sys-source" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !save.isPending) save.mutate(text.trim()); }}>
        <label className="input-field"><span>{tr('Ключ доступа GitHub')}</span><input className="input" type="password" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} /></label>
        <button className="btn" disabled={!text.trim() || save.isPending}>{tr('Сохранить')}</button>
      </form>
      {save.error && <p className="form-error" role="alert">{save.error.message}</p>}
      <p className="hint">{rich('<a>Создайте ключ на GitHub</a>: владелец, срок и право там уже выбраны. Отметьте «Only select repositories», укажите {repo} и нажмите «Generate token». Здесь ключ хранится зашифрованным и уходит только на GitHub. Он действует год, потом нужен новый.', { repo: <b>{s.repo}</b>, a: (text) => <a className="link" href={tokenPage(s.repo!)} target="_blank" rel="noopener noreferrer">{text}</a> })}</p>
    </details>
  );
}
function Source({ s }: { s: SystemView }) {
  const now: Place = !s.source ? 'none' : s.source === 'github' ? 'github' : 'own';
  const [place, setPlace] = useState<Place>(now);
  const [text, setText] = useState(now === 'own' ? s.source : '');
  const save = useSend((source: string) => api.put('/settings/system', { source }), { refresh: ['/system'], done: tr('Сохранено') });
  const changed = place === 'own' && !!text.trim() && text.trim() !== s.source;
  useUnsaved(changed);
  const pick = (p: Place) => {
    setPlace(p);
    save.reset();
    if (p !== 'own' && p !== now) save.mutate(p === 'github' ? 'github' : '');
  };
  return (
    <section>
      <h2>{tr('Откуда узнавать о новых версиях')}</h2>
      <Radios<Place> label={tr('Откуда узнавать о новых версиях')} value={place} onChange={pick}
        options={[
          ...(s.project ? [{ value: 'github' as const, label: tr('С GitHub, из хранилища проекта'), hint: s.project }] : []),
          { value: 'own', label: tr('Из своего места'), hint: tr('Своё хранилище на GitHub или свой сайт') },
          { value: 'none', label: tr('Ниоткуда'), hint: tr('Система никого не спрашивает, новую версию загружают файлом') },
        ]}
        extra={{ own: (
          <form className="sys-source" onSubmit={(e) => { e.preventDefault(); if (changed && !save.isPending) save.mutate(text.trim()); }}>
            <label className="input-field"><span>{tr('Адрес хранилища или файла versions.json')}</span><input className="input" inputMode="url" placeholder="https://github.com/company/crm" value={text} onChange={(e) => setText(e.target.value)} /></label>
            <button className="btn" disabled={!changed || save.isPending}>{tr('Сохранить')}</button>
          </form>
        ) }} />
      {save.error && <p className="form-error" role="alert">{save.error.message}</p>}
      <p className="hint sys-note">{tr('О вашей компании туда ничего не уходит. Подпись выпуска проверяется всегда: чужой файл система не поставит, откуда бы он ни пришёл.')}</p>
      {s.repo && <Token s={s} />}
    </section>
  );
}

function Top({ s, busy }: { s: SystemView; busy: boolean }) {
  const look = useSend(() => api.post<{ release: ReleaseView | null }>('/system/look'), { refresh: ['/system'] });
  const back = useAsk();
  return (
    <section className="sys-top">
      <div>
        <p className="sys-version">{tr('Версия {version}', { version: s.version })}</p>
        <p className="hint">{capital([s.since && tr('работает с {at}', { at: day(s.since) }), !s.release && (s.checkedAt && !s.checkError ? tr('новее нет, проверено {at}', { at: when(s.checkedAt) }) : s.source ? '' : tr('о новых версиях система не спрашивает'))].filter(Boolean).join(' · '))}</p>
        {s.checkError && <p className="form-error">{s.checkError}</p>}
      </div>
      <div className="sys-buttons">
        {s.source && <button type="button" className="btn" disabled={look.isPending} onClick={() => look.mutate()}>{look.isPending ? tr('Проверяем…') : tr('Проверить')}</button>}
        {s.managed && <UploadRelease>{tr('Загрузить файл выпуска')}</UploadRelease>}
        {s.previous && s.mayRestore && <Act danger title={tr('Вернуть версию {version}?', { version: s.previous.version })} confirm={tr('Вернуть')} disabled={busy || back.isPending} onConfirm={() => back.mutate({ kind: 'back' })}
          about={<><p>{tr('Система станет такой, какой была {at}, в миг обновления.', { at: when(s.previous.at) })}</p><p>{lost(s.previous.since)}</p><p>{tr('Вход закроется на несколько минут, потом всем придётся войти заново.')}</p></>}><History size={16} aria-hidden="true" /> {tr('Вернуть версию {version}', { version: s.previous.version })}</Act>}
      </div>
    </section>
  );
}

export function Updates() {
  const [, go] = useLocation();
  // Уведомление и письмо ведут сразу к окну «Обновить».
  const asked = new URLSearchParams(useSearch()).has('update');
  const [open, setOpen] = useState(asked);
  useEffect(() => { if (asked) { setOpen(true); go('/settings/system', { replace: true }); } }, [asked]);
  // Пока служба работает, страница спрашивает сама: живые события идут от сервера, который вот-вот остановится.
  const { data: s, error } = useGet<SystemView>('/system', { refetchInterval: (q) => (q.state.data?.job && !q.state.data.job.result ? 2000 : q.state.data?.asks.length ? 5000 : false) });
  if (error && !s) return <p className="hint">{error.message}</p>;
  if (!s) return <Loading />;
  const going = s.job && !s.job.result ? s.job : null;
  const busy = !s.managed || s.asleep || !!going || s.asks.some((a) => a.state !== 'done' && a.kind !== 'forget');
  const old = s.past.filter((j): j is Job => !!j?.result);
  return (
    <div className="settings-parts sys-parts">
      <Top s={s} busy={busy} />
      {(s.asleep || s.proxy || !s.managed) && (
        <ul className="sys-warn">
          {!s.managed && <li><TriangleAlert size={18} aria-hidden="true" /><span>{s.off === 'tools' ? tr('На сервере нет программ pg_dump и pg_restore не старее самой базы, поэтому копий и обновления кнопкой здесь нет. Поставьте их и перезапустите CRM.') : rich('CRM запущена без службы обновлений, поэтому копий и обновления кнопкой здесь нет. Запустите её командой <b>node deploy/box.ts</b>, и они появятся. Подробнее в справке: <a>Docker на сервере</a>.', { b: (text) => <code>{text}</code>, a: (text) => <Link href="/help/docker">{text}</Link> })}</span></li>}
          {s.asleep && <li data-bad><TriangleAlert size={18} aria-hidden="true" /><span>{tr('Служба обновлений давно не отвечает: копии не делаются, обновить нельзя. Попросите хозяина сервера выполнить команду «crm check», а в Docker перезапустить CRM.')}</span></li>}
          {s.proxy && <li data-bad><TriangleAlert size={18} aria-hidden="true" /><span>{tr('Сервер не знает, что стоит за прокси: у всех людей один адрес, и правила входа по сетям не работают. В настройках сервера нужна строка CRM_TRUST_PROXY=1.')}</span></li>}
        </ul>
      )}
      {going && <Going j={going} />}
      <Waiting s={s} />
      {s.release && !(going?.kind === 'update') && <Release s={s} busy={busy} onUpdate={() => setOpen(true)} />}
      {open && s.managed && !s.release?.other && <UpdateDialog onClose={() => setOpen(false)} />}
      {s.managed && <Copies s={s} busy={busy} />}
      {old.length > 0 && <section><h2>{tr('Прошлые обновления')}</h2><div className="panel">{old.slice(0, 5).map((j) => <Finished key={j.id} j={j} />)}</div></section>}
      <ChoiceGroupList group="system" title={tr('Правила обновлений и копий')} />
      <Source key={s.source} s={s} />
    </div>
  );
}
