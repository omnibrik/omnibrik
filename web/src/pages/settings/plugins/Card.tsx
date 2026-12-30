// Один модуль: что он может, что делал, как настроен и как от него отказаться.
import { ArrowLeft, Power, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { PluginCard } from '@crm/shared/plugin';
import { api, useGet, useSend } from '../../../app/api';
import { useCan } from '../../../app/session';
import { ConfirmButton, Dialog, Empty, Icon, Loading, Segmented } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Copy, day, Note, Once, when } from '../api/parts';
import { Access, FRESH, HOME, ModuleState, Part, type ModulesReply } from './parts';
import { PreviewView, type Target } from './PreviewView';
import { Remove } from './Remove';
import { OwnRulesForm } from './Rules';
import { Runs } from './Runs';
import { SettingsForm } from './SettingsForm';

interface Checked { ok: boolean; text: string; log: string[] }
function Check({ m }: { m: PluginCard }) {
  const check = useSend(() => api.post<Checked>(`/modules/${m.id}/check`), { refresh: [`/modules/${m.id}/runs`] });
  const r = check.data;
  return (
    <div className="pm-check">
      <button type="button" className="btn" disabled={check.isPending || m.state !== 'on'} onClick={() => check.mutate()}>{check.isPending ? tr('Проверяем…') : tr('Проверить связь')}</button>
      {r && !check.isPending && <span role="status" className={r.ok ? 'pm-good' : 'form-error'}>{r.text}</span>}
    </div>
  );
}

/** Ключ и секрет для программы, которая работает не внутри CRM, а на своём сервере. */
function Developer({ m }: { m: PluginCard }) {
  const [once, setOnce] = useState<{ title: string; text: string; value: string } | null>(null);
  const key = useSend(() => api.post<{ token: string }>(`/modules/${m.id}/key`), { onDone: (r) => setOnce({ title: tr('Ключ модуля'), text: tr('С ним программа разработчика обращается к CRM. Права у ключа те же, что вы одобрили модулю. Показываем его один раз.'), value: r.token }) });
  const sign = useSend((again: boolean) => api.post<{ secret: string }>(`/modules/${m.id}/sign-secret`, { again }), { onDone: (r) => setOnce({ title: tr('Секрет подписи'), text: tr('По нему программа разработчика узнаёт, что запрос пришёл именно от вашей CRM.'), value: r.secret }) });
  const on = m.state === 'on';
  return (
    <Part title={tr('Программа разработчика')} hint={tr('Часть этого модуля работает на своём сервере. Чтобы они с CRM узнавали друг друга, впишите туда ключ и секрет подписи.')}>
      <div className="row wrap">
        <ConfirmButton title={tr('Выдать новый ключ?')} text={tr('Прежний ключ сразу перестанет работать. Новый нужно будет вписать в программу разработчика.')} confirm={tr('Выдать ключ')} disabled={!on || key.isPending} onConfirm={() => key.mutate()}>{tr('Выдать ключ')}</ConfirmButton>
        <button type="button" className="btn" disabled={sign.isPending} onClick={() => sign.mutate(false)}>{tr('Показать секрет подписи')}</button>
        <ConfirmButton title={tr('Сменить секрет подписи?')} text={tr('Прежний сразу перестанет подходить: пока вы не впишете новый в программу разработчика, она будет отклонять запросы.')} confirm={tr('Сменить')} disabled={sign.isPending} onConfirm={() => sign.mutate(true)}>{tr('Сменить секрет')}</ConfirmButton>
      </div>
      {once && <Once {...once} onClose={() => setOnce(null)} />}
    </Part>
  );
}

function Setup({ m, keeper }: { m: PluginCard; keeper: boolean }) {
  return (
    <>
      {m.settings.length > 0 ? <Part title={tr('Настройки')}><SettingsForm key={`${m.version}`} m={m} />{m.mayCheck && <Check m={m} />}</Part> : m.mayCheck ? <Part title={tr('Связь')}><Check m={m} /></Part> : <p className="hint">{tr('Настраивать здесь нечего: модуль работает сразу.')}</p>}
      {m.hookUrls.length > 0 && (
        <Part title={tr('Адреса для других сервисов')} hint={tr('Впишите их в сервис, который должен сообщать модулю о новом. Адрес секретный: кто его знает, тот может слать запросы.')}>
          <ul className="panel pm-facts">{m.hookUrls.map((h) => <li key={h.id}><span><b>{h.name}</b><small className="api-url">{h.url}</small></span><Copy text={h.url} /></li>)}</ul>
        </Part>
      )}
      {m.external && keeper && <Developer m={m} />}
    </>
  );
}

function Allowed({ m }: { m: PluginCard }) {
  const all = useGet<ModulesReply>('/modules');
  return (
    <>
      <Access rights={m.rights} hosts={m.hosts} />
      <Part title={tr('Ваши правила для него')} hint={tr('Они сильнее того, что модуль просил при установке.')}>{all.data ? <OwnRulesForm key={JSON.stringify(m.own)} m={m} common={all.data.rules} /> : <Loading />}</Part>
    </>
  );
}

function Inside({ m, keeper, onTarget }: { m: PluginCard; keeper: boolean; onTarget: (t: Target) => void }) {
  const kinds = [...new Set(m.objects.map((o) => o.title))];
  return (
    <>
      {m.objects.length > 0 && (
        <Part title={tr('Что он добавил')} hint={tr('Это можно менять как своё: обновления ваших правок не затрут.')}>
          <dl className="cfg-contents">{kinds.map((k) => <div key={k}><dt>{k}</dt><dd>{m.objects.filter((o) => o.title === k).map((o, i) => <span key={o.id}>{i > 0 && ', '}{o.link ? <Link href={o.link}>{o.name}</Link> : o.name}</span>)}</dd></div>)}</dl>
        </Part>
      )}
      {m.steps.length > 0 && (
        <Part title={tr('Шаги для процессов')} hint={tr('В конструкторе они лежат в шаге «Системное действие».')}>
          <ul className="panel pm-facts">{m.steps.map((s) => <li key={s.id}><span><b>{s.name}</b><small>{s.usedIn.length ? tr('Используют: {list}', { list: s.usedIn.join(', ') }) : tr('Пока нигде не стоит')}</small></span></li>)}</ul>
        </Part>
      )}
      <Part title={tr('О модуле')}>
        <dl className="cfg-contents">
          <div><dt>{tr('Автор')}</dt><dd>{m.authorUrl ? <a href={m.authorUrl} target="_blank" rel="noopener noreferrer">{m.author}</a> : m.author}</dd></div>
          <div><dt>{tr('Подпись⟨модуля⟩')}</dt><dd>{m.signed ? tr('Есть: обновления принимаются только от того же автора') : tr('Нет: проверить автора нельзя')}</dd></div>
          <div><dt>{tr('Имя модуля')}</dt><dd><code>{m.id}</code></dd></div>
          {m.source && <div><dt>{tr('Откуда')}</dt><dd>{m.source}</dd></div>}
          <div><dt>{tr('Поставлен')}</dt><dd>{[day(m.installedAt), m.installedBy].filter(Boolean).join(', ')}</dd></div>
          {m.store > 0 && <div><dt>{tr('Свои записи')}</dt><dd>{tr('{n} КБ', { n: Math.max(1, Math.round(m.store / 1024)) })}</dd></div>}
        </dl>
      </Part>
      <Versions m={m} keeper={keeper} onTarget={onTarget} />
    </>
  );
}

function Versions({ m, keeper, onTarget }: { m: PluginCard; keeper: boolean; onTarget: (t: Target) => void }) {
  const list = m.versions.filter((v, i) => m.versions.findIndex((x) => x.version === v.version) === i);
  return (
    <Part title={tr('Версии')} hint={tr('Прошлую версию можно вернуть. Сначала вы увидите, что поменяется, а ваши правки и данные останутся.')}>
      <ul className="panel pm-facts">
        {list.map((v) => (
          <li key={v.version}>
            <span><b>{v.version}</b><small>{[when(v.at), v.by].filter(Boolean).join(' · ')}</small></span>
            {v.version === m.version ? <span className="status" data-on>{tr('Стоит сейчас')}</span> : keeper && <button type="button" className="btn small" onClick={() => onTarget({ revert: m.id, version: v.version })}>{tr('Вернуть')}</button>}
          </li>
        ))}
      </ul>
      {keeper && /^https?:/.test(m.source) && <div className="row"><button type="button" className="btn" onClick={() => onTarget({ url: m.source })}>{tr('Проверить, нет ли новой версии')}</button></div>}
    </Part>
  );
}

type Tab = 'setup' | 'access' | 'runs' | 'inside';
export function Card({ id }: { id: string }) {
  const [, go] = useLocation();
  const keeper = useCan('modules');
  const { data: m, error } = useGet<PluginCard>(`/modules/${id}`);
  const [tab, setTab] = useState<Tab>('setup');
  const [target, setTarget] = useState<Target | null>(null);
  const [removing, setRemoving] = useState(false);
  const turn = useSend((on: boolean) => api.post(`/modules/${id}/switch`, { on }), { refresh: [...FRESH, '/processes', '/directory', '/me'], onDone: (_, on) => say(on ? tr('Модуль включён') : tr('Модуль выключен')) });
  const back = <button type="button" className="link pm-back" onClick={() => go(HOME)}><ArrowLeft size={15} /> {tr('Все модули')}</button>;
  if (error) return <>{back}<Empty title={tr('Такого модуля нет')} text={error.message} /></>;
  if (!m) return <Loading />;
  const on = m.state === 'on';
  return (
    <>
      {back}
      <header className="pm-head pm-top">
        <span className="pm-icon"><Icon name={m.icon} size={22} /></span>
        <div>
          <h2>{m.name} <ModuleState m={m} /></h2>
          <small>{[tr('Версия {version}', { version: m.version }), m.author].join(' · ')}</small>
        </div>
        {keeper && (
          <div className="page-actions">
            {on ? <ConfirmButton title={tr('Выключить модуль?')} text={tr('Его кнопки, страницы и события перестанут работать, а заявки остановятся на его шагах. Данные и настройки останутся, включить можно в любой момент.')} confirm={tr('Выключить')} disabled={turn.isPending} onConfirm={() => turn.mutate(false)}><Power size={15} /> {tr('Выключить')}</ConfirmButton>
              : <button type="button" className="btn primary" disabled={turn.isPending} onClick={() => turn.mutate(true)}><Power size={15} /> {tr('Включить')}</button>}
            <button type="button" className="btn" onClick={() => setRemoving(true)}><Trash2 size={15} /> {tr('Удалить')}</button>
          </div>
        )}
      </header>
      <p className="pm-about">{m.about}</p>
      {m.stopped && <Note kind="danger"><b>{tr('Система выключила модуль сама')}</b><span>{m.stopped}</span></Note>}
      {m.pending && (
        <Note kind="warn">
          <b>{tr('Версия {version} ждёт вашего решения', { version: m.pending })}</b>
          <span>{tr('Посмотрите, что в ней изменится и что она просит. Пока вы не решили, работает прежняя.')}</span>
          {keeper && <button type="button" className="btn small" onClick={() => setTarget({ pending: m.id })}>{tr('Посмотреть и решить')}</button>}
        </Note>
      )}
      <Segmented label={tr('Раздел модуля')} value={tab} onChange={setTab} options={[{ value: 'setup', label: tr('Настройка') }, { value: 'access', label: tr('Доступ') }, { value: 'runs', label: tr('Журнал⟨модуля⟩') }, { value: 'inside', label: tr('О модуле') }]} />
      <div className="pm-body">
        {tab === 'setup' && <Setup m={m} keeper={keeper} />}
        {tab === 'access' && <Allowed m={m} />}
        {tab === 'runs' && <Runs m={m} />}
        {tab === 'inside' && <Inside m={m} keeper={keeper} onTarget={setTarget} />}
      </div>
      {target && (
        <Dialog open wide onOpenChange={(o) => !o && setTarget(null)} title={'revert' in target ? tr('Вернуть прошлую версию') : tr('Обновление модуля')}>
          <PreviewView target={target} onCancel={() => setTarget(null)} onDone={(p) => { setTarget(null); say(tr('Теперь стоит версия {version}', { version: p.version })); }} />
        </Dialog>
      )}
      {removing && <Remove m={m} onClose={() => setRemoving(false)} />}
    </>
  );
}
