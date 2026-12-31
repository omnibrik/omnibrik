// Карточка строки: поля, комментарии, история, заявки. Открывается по адресу ?row=<id>.
import { Combine, Link2, MoreHorizontal, Play, ShieldCheck, Trash2 } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { ownerFieldOf, SYSTEM_FIELDS, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useCan, useDirectory } from '../../app/session';
import { FieldsForm, FieldValue, type Labels } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { SlotsFrom } from '../../ui/slot';
import { Reveals } from '../../ui/secret';
import { Dialog, Empty, IconButton, Loading, Picker, Segmented } from '../../ui/kit';
import { say } from '../../ui/toast';
import { DocumentButton } from '../papers/Documents';
import { useChoices } from '../settings/Choices';
import { ModuleButtons, ModulePanels } from '../settings/plugins/Spots';
import { AccessButton } from '../settings/portal/Access';
import { Discussion } from '../talk/Discussion';
import { StartDialog } from '../tasks/StartDialog';
import { startable } from './BulkStart';
import { Contact } from './Contact';
import { MergeWith } from './Merge';
import { WhyRemove } from './WhyRemove';
import { allFields, closedText, putRow, showFirstError, type BaseInfo, type Row } from './data';
import { rich } from '../../ui/rich';

interface Card {
  baseId: string;
  title: string;
  row: Row;
  labels: Labels;
  /** reveal: можно открыть секреты и скрытую часть этой строки. */
  can: { edit: boolean; remove: boolean; reveal: boolean; history: boolean };
}
interface History {
  labels: Labels;
  items: { id: number; at: string; userId: string | null; event: string; /** Почему строку удалили. */ reason: string | null; requestId: string | null; requestNo: number | null; /** Запись другой строки, которую объединили с этой. */ fromNo?: number | null; changes: { field: string; from: Json; to: Json; currency?: [string | null, string | null] }[] }[];
}
const when = (at: string) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', ...(new Date(at).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });

const EVENTS: Record<string, string> = { create: tr('Строка создана'), import: tr('Строка загружена из файла'), delete: tr('Строка удалена'), restore: tr('Строка возвращена из корзины') };

function HistoryList({ rowId, fields }: { rowId: string; fields: FieldDef[] }) {
  const d = useDirectory();
  const { data, error } = useGet<History>(`/rows/${rowId}/history`);
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  const all = [...fields, ...SYSTEM_FIELDS];
  const show = (field: FieldDef, value: Json, code?: string | null) =>
    value === null ? <span className="hint">{tr('пусто')}</span> : <FieldValue field={{ ...field, currencyField: undefined, currency: code ?? field.currency }} value={value} labels={data.labels} />;
  return (
    <ol className="history">
      {data.items.map((h) => (
        <li key={h.id}>
          <p>
            <b>{h.userId ? (d.user(h.userId)?.name ?? tr('Неизвестно')) : h.requestId ? tr('Процесс') : tr('Система')}</b> <time>{when(h.at)}</time>
            {h.requestId && <> {rich('по <a>заявке № {no}</a>', { a: (text) => <Link href={`/requests/${h.requestId}`}>{text}</Link> }, { no: h.requestNo ?? '' })}</>}
            {h.fromNo && <span className="hint"> {tr('в строке № {no} до объединения', { no: h.fromNo })}</span>}
          </p>
          {EVENTS[h.event] && <p>{h.reason ? tr('{what}. Почему: {reason}', { what: EVENTS[h.event], reason: h.reason }) : EVENTS[h.event]}</p>}
          {h.event !== 'restore' && h.changes.length > 0 && (
            <ul>
              {h.changes.map((c) => {
                if (c.field === '@merged') return <li key={c.field}>{c.to === null ? tr('Объединение отменено: строка № {no} снова отдельно', { no: String(c.from) }) : tr('Сюда перешло всё из строки № {no}', { no: String(c.to) })}</li>;
                const field = all.find((f) => f.id === c.field);
                if (!field) return null;
                return (
                  <li key={c.field}>
                    <span className="hint">{field.name}:</span> {h.event === 'change' && <>{show(field, c.from, c.currency?.[0])} <span aria-label={tr('стало')}>→</span> </>}{show(field, c.to, c.currency?.[1])}
                  </li>
                );
              })}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

const STATUS: Record<string, string> = { active: tr('В работе'), done: tr('Закончена'), failed: tr('Отказ'), cancelled: tr('Отменена'), error: tr('Остановлена ошибкой') };
interface RequestItem { id: string; no: number; title: string; status: string; processName?: string; createdAt: string }
function Requests({ rowId }: { rowId: string }) {
  const { data, error } = useGet<RequestItem[] | { items: RequestItem[] }>(`/requests?rowId=${rowId}`);
  const list = Array.isArray(data) ? data : data?.items;
  if (error) return <p className="hint">{tr('Заявки не загрузились: {message}', { message: error.message })}</p>;
  if (!list) return <Loading />;
  if (!list.length) return <p className="hint">{tr('Заявок с этой строкой пока нет.')}</p>;
  return (
    <div className="panel">
      {list.map((r) => (
        <Link key={r.id} href={`/requests/${r.id}`} className="request-item">
          <span><b>{tr('№ {no}.', { no: r.no })} {r.title || r.processName}</b><small>{when(r.createdAt)}</small></span>
          <span className="status" data-on={r.status === 'done' || undefined}>{STATUS[r.status] ?? r.status}</span>
        </Link>
      ))}
    </div>
  );
}

export function RowCard({ id, base, onClose }: { id: string; base: BaseInfo; onClose: () => void }) {
  const d = useDirectory();
  const [, go] = useLocation();
  const audits = useCan('audit');
  const lead = ownerFieldOf(base.fields);
  const url = `/rows/${id}`;
  const { data, error } = useGet<Card>(url);
  const asked = new URLSearchParams(useSearch()).get('tab');
  const [tab, setTab] = useState<'fields' | 'talk' | 'history' | 'requests'>(asked === 'talk' ? 'talk' : 'fields');
  /** Правки держатся отдельно от строки: пока человек печатает, чужое обновление не сотрёт набранное. */
  const [changes, setChanges] = useState<RowData>({});
  const [from, setFrom] = useState<Row | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [merging, setMerging] = useState(false);
  const [startId, setStartId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const needsWhy = useChoices().data?.values.rowReason;

  const dirty = Object.keys(changes).length > 0;
  useUnsaved(dirty);
  const row = dirty && from ? from : data?.row;
  const listUrl = `/bases/${base.id}`;
  const clear = () => { setChanges({}); setFrom(null); save.reset(); };
  const save = useSend((version: number) => api.patch<{ row: Row; labels: Labels }>(url, { version, data: changes }), {
    onDone: async (r) => {
      putRow(base.id, r.row, r.labels);
      await refresh(url, listUrl);
      clear();
      say(tr('Сохранено'));
    },
  });
  const assign = useSend((body: object) => api.patch(url, { version: data!.row.version, ...body }), { refresh: [url, listUrl] });
  const remove = useSend((reason: string) => api.del(url, reason ? { reason } : undefined), {
    refresh: [listUrl],
    onDone: () => {
      onClose();
      say(tr('«{title}» в корзине', { title: data?.title ?? '' }), () => void api.post(`${url}/restore`).then(() => refresh(listUrl), (e: Error) => say(e.message)));
    },
  });

  const processes = startable(d.processes, base.id);
  const fields = allFields(base);
  const closed = Object.fromEntries((base.dashed ?? []).map((f) => [f.id, closedText()]));
  const readonly = data?.can.edit ? base.fields.filter((f) => !base.writable.includes(f.id)).map((f) => f.id) : base.fields.map((f) => f.id);
  const change = (values: RowData) => {
    if (!row) return;
    if (!dirty) setFrom(row);
    setChanges(Object.fromEntries(Object.entries(values).filter(([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(row.data[k] ?? null))));
  };
  const close = () => (dirty ? setLeaving(true) : onClose());
  const conflict = save.error?.status === 409 && save.error.code === 'conflict';
  const copyLink = async () => {
    await navigator.clipboard.writeText(`${location.origin}/bases/${base.id}?row=${id}`);
    say(tr('Ссылка скопирована'));
  };

  return (
    <Dialog open side onOpenChange={close} title={data?.title ?? tr('Строка')} about={data ? tr('№ {no} · {name}', { no: data.row.no, name: base.name }) : undefined}>
      {error?.code === 'limit' ? (
        <Empty title={tr('Предел просмотров')} text={error.message} />
      ) : error?.code === 'merged' ? (
        <Empty title={tr('Строку объединили')} text={error.message}><button type="button" className="btn primary" onClick={() => go(`/bases/${base.id}?row=${error.fields.row}`)}>{tr('Открыть главную строку')}</button></Empty>
      ) : error ? (
        <Empty title={tr('Строка недоступна')} text={error.status === 404 ? tr('Её удалили. Вернуть можно из корзины базы.') : tr('Она вам не открыта. Попросите доступ у ответственного.')} />
      ) : !data || !row ? (
        <Loading />
      ) : (
        <>
          <div className="card-actions">
            <Contact rowId={id} title={data.title} />
            <DocumentButton rowId={id} title={data.title} />
            <AccessButton rowId={id} title={data.title} />
            {processes.length > 0 && (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild><button type="button" className="btn small"><Play size={14} /> {tr('Запустить процесс')}</button></DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="menu" align="start" sideOffset={4}>
                    {processes.map((p) => <DropdownMenu.Item key={p.id} className="menu-item" onSelect={() => setStartId(p.id)}>{p.name}</DropdownMenu.Item>)}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
            <span className="grow" />
            {audits && <IconButton label={tr('Кто открывал эту строку')} onClick={() => go(`/settings/guard?base=${base.id}&row=${id}`)}><ShieldCheck size={16} /></IconButton>}
            <IconButton label={tr('Скопировать ссылку')} onClick={() => void copyLink()}><Link2 size={16} /></IconButton>
            {data.can.remove && (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={16} /></button></DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                    {data.can.edit && <DropdownMenu.Item className="menu-item" onSelect={() => setMerging(true)}><Combine size={16} /> {tr('Объединить с другой строкой')}</DropdownMenu.Item>}
                    <DropdownMenu.Item className="menu-item" onSelect={() => (needsWhy ? setRemoving(true) : remove.mutate(''))}><Trash2 size={16} /> {tr('Удалить строку')}</DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
          </div>
          <ModuleButtons of={base.id} subject={{ kind: 'row', id, baseId: base.id }} />
          <Segmented label={tr('Раздел карточки')} value={tab} onChange={setTab} options={[{ value: 'fields', label: tr('Поля') }, { value: 'talk', label: tr('Обсуждение') }, ...(data.can.history ? [{ value: 'history' as const, label: tr('История') }] : []), { value: 'requests', label: tr('Заявки') }]} />
          {tab === 'fields' && (
            <form className="card-form" data-kept onSubmit={(e) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate(row.version, { onError: showFirstError }); }}>
              {data.can.edit && <ModuleButtons of={base.id} subject={{ kind: 'form', id, baseId: base.id }} values={{ ...row.data, ...changes }} onSet={(set) => change({ ...row.data, ...changes, ...set })} />}
              <Reveals url={url} can={data.can.reveal}>
                <SlotsFrom value={`/slots?row=${row.id}&`}><PickFrom value={{ url: `/bases/${base.id}/pick`, rowId: row.id, data: changes }}><FieldsForm addRows fields={fields} closed={closed} values={{ ...row.data, ...changes }} onChange={change} errors={save.error?.fields} labels={data.labels} readonly={readonly} /></PickFrom></SlotsFrom>
              </Reveals>
              <div className="card-owner">
                <div className="input-field">
                  <span>{tr('Ответственный')}</span>
                  {data.can.edit && (!lead || base.writable.includes(lead.id)) ? <Picker label={tr('Ответственный')} placeholder={tr('Не назначен')} value={data.row.ownerId ? [data.row.ownerId] : []} options={d.users.filter((u) => u.active || u.id === data.row.ownerId).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name }))} onChange={([v]) => assign.mutate({ ownerId: v ?? null })} /> : <span>{d.user(data.row.ownerId)?.name ?? tr('Не назначен')}</span>}
                  {lead && <small className="hint">{tr('Тот, кто выбран в поле «{name}»', { name: lead.name })}</small>}
                </div>
                <div className="input-field">
                  <span>{tr('Команда')}</span>
                  {data.can.edit ? <Picker label={tr('Команда')} placeholder={tr('Без команды')} value={data.row.teamId ? [data.row.teamId] : []} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([v]) => assign.mutate({ teamId: v ?? null })} /> : <span>{d.team(data.row.teamId)?.name ?? tr('Без команды')}</span>}
                </div>
              </div>
              <p className="hint">{tr('Создана {when}', { when: when(data.row.createdAt) })}{data.row.authorId && `, ${d.user(data.row.authorId)?.name ?? ''}`}</p>
              {conflict && (
                <div className="notice" role="alert">
                  <p>{tr('Пока вы заполняли форму, строку изменил кто-то другой. Ваши правки на месте.')}</p>
                  <div className="row">
                    <button type="button" className="btn small" onClick={async () => save.mutate((await api.get<Card>(url)).row.version)}>{tr('Сохранить мои правки')}</button>
                    <button type="button" className="btn small" onClick={async () => { await refresh(url); clear(); }}>{tr('Взять новую версию')}</button>
                  </div>
                </div>
              )}
              {dirty && !conflict && (
                <footer className="card-foot">
                  <button type="button" className="btn" onClick={clear}>{tr('Отменить правки')}</button>
                  <button type="submit" className="btn primary" disabled={save.isPending}>{tr('Сохранить')}</button>
                </footer>
              )}
            </form>
          )}
          {tab === 'fields' && <ModulePanels of={base.id} subject={{ kind: 'row', id, baseId: base.id }} />}
          {tab === 'talk' && <Discussion kind="rows" id={id} />}
          {tab === 'history' && <HistoryList rowId={id} fields={base.fields} />}
          {tab === 'requests' && <Requests rowId={id} />}
        </>
      )}
      <Dialog open={leaving} onOpenChange={setLeaving} title={tr('Закрыть без сохранения?')} about={tr('Правки в этой строке пропадут.')}>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => setLeaving(false)}>{tr('Вернуться к строке')}</button>
          <button type="button" className="btn danger" onClick={onClose}>{tr('Закрыть')}</button>
        </div>
      </Dialog>
      {removing && <WhyRemove n={1} busy={remove.isPending} onClose={() => setRemoving(false)} onRemove={(reason) => remove.mutate(reason)} />}
      {merging && data && <MergeWith base={base} row={data.row} onClose={() => setMerging(false)} onDone={(main) => { setMerging(false); if (main !== id) go(`/bases/${base.id}?row=${main}`); }} />}
      {startId && <StartDialog processId={startId} rowId={id} about={{ id, baseId: base.id, title: data?.title ?? '' }} open onOpenChange={() => setStartId(null)} />}
    </Dialog>
  );
}
