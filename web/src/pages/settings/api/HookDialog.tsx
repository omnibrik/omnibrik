import { useState } from 'react';
import { cleanFilter, everything, type FieldDef, type Filter } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { HOOK_EVENT_IDS, HOOK_EVENTS, hookAbout, type HookEvent, type HookSettings, type HookView } from '@crm/shared/operations';
import type { ProcessDef } from '@crm/shared/process';
import { requestFields } from '@crm/shared/tree';
import { api, useGet, useSend } from '../../../app/api';
import { useDirectory, useIsAdmin } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Chips, ConfirmButton, Dialog, Picker, Radios, Toggle } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { HookState } from './Hooks';
import { FieldError, Note, when } from './parts';

const FRESH = ['/webhooks'];
const ABOUT = ['base', 'process', 'inbox', 'people'] as const;
const EMPTY: HookSettings = { name: '', url: '', events: [], bases: null, processes: null, filter: null, details: false, fields: [], personal: false, active: true };

export function HookDialog({ h, onClose, onSecret }: { h: HookView | null; onClose: () => void; onSecret: (s: { title: string; text: string; value: string }) => void }) {
  const d = useDirectory();
  const admin = useIsAdmin();
  const [f, setF] = useState<HookSettings>(() => {
    const { name, url, events, bases, processes, filter, details, fields, personal, active } = h ?? EMPTY;
    return { name, url, events, bases, processes, filter, details, fields, personal, active };
  });
  const set = (patch: Partial<HookSettings>) => setF((old) => ({ ...old, ...patch }));
  const has = (what: (typeof ABOUT)[number]) => f.events.some((e) => hookAbout(e) === what);

  const base = has('base') && f.bases?.length === 1 ? d.base(f.bases[0]) : undefined;
  const processId = has('process') && f.processes?.length === 1 ? f.processes[0] : null;
  const { data: process } = useGet<{ def: ProcessDef }>(processId && `/processes/${processId}`);
  const fields: FieldDef[] = [...(base?.fields ?? []), ...(process ? requestFields(process.def) : [])];
  // Пока поля процесса не пришли, выбранное раньше не трогаем.
  const chosen = processId && !process ? f.fields : f.fields.filter((id) => fields.some((x) => x.id === id));
  const personal = fields.some((x) => x.personal && chosen.includes(x.id));

  const save = useSend(
    () => {
      const filter: Filter | null = base && f.filter ? cleanFilter(f.filter, base.fields) : null;
      const body: HookSettings = { ...f, bases: has('base') ? f.bases : null, processes: has('process') ? f.processes : null, filter: filter?.items.length ? filter : null, fields: chosen, personal: personal && f.personal };
      return h ? api.patch<{ secret?: string }>(`/webhooks/${h.id}`, body) : api.post<{ secret?: string }>('/webhooks', body);
    },
    {
      refresh: FRESH, ...(h ? { done: tr('Сохранено') } : {}),
      onDone: (r) => (r.secret ? onSecret({ title: tr('Веб-хук добавлен'), text: tr('Это секрет для проверки подписи: по нему ваша программа убедится, что событие прислала именно эта система. Скопируйте его сейчас, больше он не показывается.'), value: r.secret }) : onClose()),
    },
  );
  const test = useSend(() => api.post(`/webhooks/${h!.id}/test`), { refresh: FRESH, done: tr('Пробное событие отправлено. Ответ появится в журнале отправок'), onDone: onClose });
  const rotate = useSend(() => api.post<{ secret: string; oldUntil: string }>(`/webhooks/${h!.id}/secret`), {
    refresh: FRESH, onDone: (r) => onSecret({ title: tr('Новый секрет'), text: tr('Поменяйте его в своей программе до {when}: до этого времени подходят оба. Больше секрет не показывается.', { when: when(r.oldUntil) }), value: r.secret }),
  });
  const back = useSend(() => api.post(`/webhooks/${h!.id}/restore`), { refresh: FRESH });
  const remove = useSend(() => api.del(`/webhooks/${h!.id}`), { refresh: FRESH, onDone: () => { say(tr('Веб-хук удалён'), () => back.mutate()); onClose(); } });
  const error = (k: string) => <FieldError fields={save.error?.fields} k={k} />;

  const groups = { base: tr('Базы'), process: tr('Процессы'), inbox: tr('Переписка'), people: tr('Сотрудники') };
  const bases = d.bases.filter((b) => admin || b.grant.view === 'all').map((b) => ({ value: b.id, label: b.name }));
  const processes = d.processes.filter((p) => p.published && !p.isBlock && (admin || p.grant.watch === 'all')).map((p) => ({ value: p.id, label: p.name }));
  const lacks = !admin && ((has('base') && !f.bases?.length) || (has('process') && !f.processes?.length));
  return (
    <Dialog side open onOpenChange={(o) => !o && onClose()} title={h ? h.name : tr('Новый веб-хук')}>
      <div className="api-card">
        <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {h?.stopped && <Note kind="danger"><span>{h.stopped}</span><span>{tr('После включения то, что не дошло, можно повторить из журнала отправок.')}</span></Note>}
          {h && <div className="row wrap"><HookState h={h} /><Toggle on={f.active} onChange={(active) => set({ active })}>{tr('Отправлять события')}</Toggle></div>}
          <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus={!h} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={tr('Например, Заявки в бухгалтерию')} />{error('name')}</label>
          <label className="input-field">
            <span>{tr('Куда отправлять')}</span>
            <input className="input" type="url" inputMode="url" spellCheck={false} value={f.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/hooks" />
            {/^http:/i.test(f.url.trim()) ? <small className="form-error">{tr('По http:// данные идут открытым текстом: их увидит любой на пути. Возьмите адрес с https://')}</small> : <small className="hint">{tr('Адрес, который дала другая программа')}</small>}
            {error('url')}
          </label>
          <div className="input-field">
            <span>{tr('О чём сообщать')}</span>
            <div className="api-events">
              {ABOUT.map((what) => (
                <div key={what}>
                  <small>{groups[what]}</small>
                  <Chips<HookEvent> options={HOOK_EVENT_IDS.filter((e) => hookAbout(e) === what).map((e) => ({ value: e, label: tr(HOOK_EVENTS[e].name) }))} value={f.events.filter((e) => hookAbout(e) === what)}
                    onChange={(list) => set({ events: [...f.events.filter((e) => hookAbout(e) !== what), ...list] })} />
                </div>
              ))}
            </div>
            {error('events')}
          </div>
          {has('base') && (
            <div className="input-field">
              <span>{tr('В каких базах')}</span>
              <Picker multiple label={tr('В каких базах')} placeholder={admin ? tr('Во всех') : tr('Выберите базы')} value={f.bases ?? []} options={bases} onChange={(list) => set({ bases: list.length ? list : null, filter: null, fields: [] })} />
              {error('bases')}
            </div>
          )}
          {base && (
            <div className="input-field">
              <span>{tr('Только если')}</span>
              <FilterEditor filter={f.filter ?? everything} fields={base.fields} onChange={(filter) => set({ filter })} empty={tr('Условий нет: сообщать о каждой строке')} />
              {error('filter')}
            </div>
          )}
          {has('process') && (
            <div className="input-field">
              <span>{tr('В каких процессах')}</span>
              <Picker multiple label={tr('В каких процессах')} placeholder={admin ? tr('Во всех') : tr('Выберите процессы')} value={f.processes ?? []} options={processes} onChange={(list) => set({ processes: list.length ? list : null, fields: [] })} />
              {error('processes')}
            </div>
          )}
          <div className="input-field">
            <span>{tr('Что отправлять')}</span>
            <Radios label={tr('Что отправлять')} value={f.details ? 'full' : 'thin'} onChange={(v) => set({ details: v === 'full' })} options={[
              { value: 'thin', label: tr('Только вид события и номер'), hint: tr('Безопаснее: остальное программа спросит сама по своему ключу') },
              { value: 'full', label: tr('Ещё название, состояние, имена и текст сообщения'), hint: tr('Эти данные уйдут за пределы системы') },
            ]} />
          </div>
          {fields.length > 0 && (
            <div className="input-field">
              <span>{tr('Значения полей')}</span>
              <Picker multiple label={tr('Значения полей')} placeholder={tr('Не отправлять')} value={chosen} options={fields.map((x) => ({ value: x.id, label: x.name, ...(x.personal ? { hint: tr('Личное') } : {}) }))} onChange={(list) => set({ fields: list })} />
              {error('fields')}
              {personal ? (
                <Note kind="danger">
                  {tr('Среди выбранных полей есть личные данные.')}
                  <Toggle on={f.personal} onChange={(on) => set({ personal: on })}>{tr('Отправлять личные данные по этому адресу')}</Toggle>
                  {error('personal')}
                </Note>
              ) : chosen.length > 0 && <Note kind="warn">{tr('Значения этих полей будут уходить за пределы системы.')}</Note>}
            </div>
          )}
          <div className="dialog-actions spread">
            {h && <button type="button" className="btn" disabled={remove.isPending} onClick={() => remove.mutate()}>{tr('Удалить')}</button>}
            <button className="btn primary" disabled={!f.name.trim() || !f.url.trim() || !f.events.length || lacks || (personal && !f.personal) || save.isPending}>{h ? tr('Сохранить') : tr('Добавить веб-хук')}</button>
          </div>
        </form>
        {h && (
          <section className="card-block">
            <h3>{tr('Проверка и секрет')}</h3>
            <p className="hint">{h.oldSecretUntil ? tr('Секрет недавно сменили. До {when} подходят и старый, и новый.', { when: when(h.oldSecretUntil) }) : tr('Каждое событие подписано секретом. Если его мог увидеть кто-то чужой, смените секрет: ещё сутки будут подходить оба.')}</p>
            <div className="card-actions">
              <button type="button" className="btn" disabled={!h.active || test.isPending} onClick={() => test.mutate()}>{tr('Отправить пробное событие')}</button>
              <ConfirmButton title={tr('Сменить секрет?')} text={tr('Новый секрет покажем один раз. Старый перестанет подходить через сутки.')} confirm={tr('Сменить секрет')} disabled={rotate.isPending} onConfirm={() => rotate.mutate()}>{tr('Сменить секрет')}</ConfirmButton>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
