// Меню бота: какие кнопки, что они делают и кому видны.
import { ArrowDown, ArrowUp, Plus, TriangleAlert, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { CLIENT_MENU, MENU_KINDS, type BotMenuItem, type BotView, type MenuKind, type TelegramChoices } from '@crm/shared/telegram';
import { api, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Chips, Dialog, IconButton, Picker, Select, Toggle } from '../../../ui/kit';
import { useChoices } from '../Choices';

const shift = <T,>(list: T[], from: number, to: number): T[] => {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};
let n = 0;

function Item({ x, client, choices, onChange, onMove, onRemove, first, last }: { x: BotMenuItem; client: boolean; choices?: TelegramChoices; onChange: (p: Partial<BotMenuItem>) => void; onMove: (by: number) => void; onRemove: () => void; first: boolean; last: boolean }) {
  const d = useDirectory();
  const processes = (choices?.processes ?? []).filter((p) => !client || p.open);
  const process = processes.find((p) => p.id === x.processId);
  const risky = useChoices().data?.values.phoneRisky;
  return (
    <li className="tg-card">
      <div className="tg-top">
        <Select label={tr('Что делает кнопка')} value={x.kind} options={(Object.keys(MENU_KINDS) as MenuKind[]).filter((k) => !client || CLIENT_MENU.includes(k)).map((k) => ({ value: k, label: tr(MENU_KINDS[k].name) }))} onChange={(kind) => onChange({ kind, ...(!x.name && kind !== 'start' && kind !== 'text' && kind !== 'report' ? { name: tr(MENU_KINDS[kind].name) } : {}) })} />
        <div className="tg-tools">
          <IconButton label={tr('Выше')} disabled={first} onClick={() => onMove(-1)}><ArrowUp size={16} /></IconButton>
          <IconButton label={tr('Ниже')} disabled={last} onClick={() => onMove(1)}><ArrowDown size={16} /></IconButton>
          <IconButton label={tr('Убрать кнопку')} side="left" onClick={onRemove}><X size={16} /></IconButton>
        </div>
      </div>
      {x.kind === 'start' && (
        <div className="input-field">
          <span>{tr('Процесс')}</span>
          <Picker label={tr('Процесс')} required value={x.processId ? [x.processId] : []} options={processes.map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => onChange({ processId: id ?? null, ...(x.name ? {} : { name: (processes.find((p) => p.id === id)?.name ?? '').slice(0, 64) }) })} />
          {client && !processes.length && <small className="hint">{tr('Подходящих процессов нет. Клиент запускает только опубликованный процесс, который начинается по ссылке.')}</small>}
          {!client && process?.closed && !risky && <small className="hint">{tr('Здесь платят зарплату или меняют людей и права, поэтому бот пришлёт только ссылку в CRM.')}</small>}
        </div>
      )}
      {x.kind === 'report' && (
        <div className="input-field">
          <span>{tr('Отчёт')}</span>
          <Picker label={tr('Отчёт')} required value={x.reportId ? [x.reportId] : []} options={(choices?.reports ?? []).map((r) => ({ value: r.id, label: r.name }))} onChange={([id]) => onChange({ reportId: id ?? null, ...(x.name ? {} : { name: (choices?.reports.find((r) => r.id === id)?.name ?? '').slice(0, 64) }) })} />
          <p className="tg-warn"><TriangleAlert size={16} /><span>{tr('Числа отчёта уйдут на серверы Телеграма. Личные и скрытые поля бот не покажет.')}</span></p>
        </div>
      )}
      <div className="tg-two">
        <label className="input-field"><span>{tr('Надпись на кнопке')}</span><input className="input" required maxLength={64} value={x.name} onChange={(e) => onChange({ name: e.target.value })} /></label>
        <label className="input-field"><span>{tr('Команда, если нужна')}</span><input className="input" maxLength={33} spellCheck={false} autoCapitalize="off" placeholder="/order" value={x.command && `/${x.command}`} onChange={(e) => onChange({ command: e.target.value.replace(/^\/+/, '').toLowerCase() })} /></label>
      </div>
      {x.kind === 'text' && <label className="input-field"><span>{tr('Что пришлёт бот')}</span><textarea className="input" required rows={3} maxLength={3500} value={x.text} onChange={(e) => onChange({ text: e.target.value })} /></label>}
      {x.kind === 'growth' && <Toggle on={x.sums} onChange={(sums) => onChange({ sums })}>{tr('Показывать суммы. Они останутся на серверах Телеграма')}</Toggle>}
      {!client && (
        <div className="input-field">
          <span>{tr('Кому видна')}</span>
          <Chips options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={x.roleIds} onChange={(roleIds) => onChange({ roleIds })} />
          <small className="hint">{x.roleIds.length ? tr('Только этим ролям.') : tr('Никто не выбран: кнопку видят все сотрудники.')} {x.kind === 'start' ? tr('Право запускать процесс проверяется отдельно.') : x.kind === 'report' ? tr('Право видеть отчёт проверяется отдельно.') : ''}</small>
        </div>
      )}
    </li>
  );
}

export function MenuDialog({ bot, choices, onClose }: { bot: BotView; choices?: TelegramChoices; onClose: () => void }) {
  const [list, setList] = useState<BotMenuItem[]>(bot.menu);
  const client = bot.kind === 'client';
  const save = useSend(() => api.patch(`/telegram/bots/${bot.id}`, { menu: list.map((x) => ({ ...x, id: x.id.startsWith('new-') ? '' : x.id })) }), { refresh: ['/telegram'], done: tr('Меню сохранено'), onDone: onClose });
  const patch = (id: string, p: Partial<BotMenuItem>) => setList((l) => l.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const add = () => setList((l) => [...l, { id: `new-${++n}`, kind: 'start', name: '', command: '', roleIds: [], processId: null, reportId: null, text: '', sums: false }]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} wide title={tr('Меню бота «{name}»', { name: bot.name })}>
      <form className="tg-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <p className="hint">{client ? tr('Эти кнопки видит каждый, кто открыл бота. Обычные сообщения клиента приходят во «Входящие».') : tr('Кнопки стоят внизу чата. Каждый видит только то, что открыто его роли.')}</p>
        {list.length > 0 && (
          <>
            <div className="tg-preview" aria-hidden>{list.map((x) => <span key={x.id}>{x.name || tr('Без названия')}</span>)}</div>
            <ul className="tg-cards">
              {list.map((x, i) => <Item key={x.id} x={x} client={client} choices={choices} first={!i} last={i === list.length - 1} onChange={(p) => patch(x.id, p)} onMove={(by) => setList((l) => shift(l, i, i + by))} onRemove={() => setList((l) => l.filter((y) => y.id !== x.id))} />)}
            </ul>
          </>
        )}
        <button type="button" className="btn tg-start" onClick={add}><Plus size={16} /> {tr('Добавить кнопку')}</button>
        {save.error && <p className="form-error" role="alert">{save.error.message}</p>}
        <div className="dialog-actions"><button className="btn primary" disabled={save.isPending}>{tr('Сохранить меню')}</button></div>
      </form>
    </Dialog>
  );
}
