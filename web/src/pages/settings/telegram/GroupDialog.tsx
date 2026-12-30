// Групповой чат: о каких процессах, шагах и событиях бот туда пишет.
import { Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { GROUP_EVENTS, STEP_EVENTS, type BotView, type GroupEvent, type GroupRule, type GroupView, type TelegramChoices } from '@crm/shared/telegram';
import { api, useSend } from '../../../app/api';
import { Chips, ConfirmButton, Dialog, IconButton, Picker, Select } from '../../../ui/kit';

const EVENTS = (Object.keys(GROUP_EVENTS) as GroupEvent[]).map((e) => ({ value: e, label: tr(GROUP_EVENTS[e]) }));

function Rule({ r, choices, onChange, onRemove }: { r: GroupRule; choices?: TelegramChoices; onChange: (r: GroupRule) => void; onRemove: () => void }) {
  const list = (choices?.processes ?? []).filter((p) => p.watch || p.id === r.processId);
  const every = !!choices && choices.processes.every((p) => p.watch);
  const process = list.find((p) => p.id === r.processId);
  const bySteps = r.events.some((e) => STEP_EVENTS.includes(e));
  return (
    <li className="tg-card">
      <div className="tg-top">
        <Picker label={tr('Процесс')} required placeholder={tr('Выберите процесс')} value={[r.processId ?? '-']} options={[...(every || !r.processId ? [{ value: '-', label: tr('Любой процесс') }] : []), ...list.map((p) => ({ value: p.id, label: p.name }))]} onChange={([id]) => onChange({ ...r, processId: !id || id === '-' ? null : id, stepIds: [] })} />
        <IconButton label={tr('Убрать правило')} side="left" onClick={onRemove}><X size={16} /></IconButton>
      </div>
      <div className="input-field"><span>{tr('О чём писать')}</span><Chips options={EVENTS} value={r.events} onChange={(events) => onChange({ ...r, events })} /></div>
      {process && bySteps && process.steps.length > 0 && (
        <div className="input-field"><span>{tr('На каких шагах')}</span><Picker multiple label={tr('Шаги')} placeholder={tr('На любом')} value={r.stepIds} options={process.steps.map((s) => ({ value: s.id, label: s.name }))} onChange={(stepIds) => onChange({ ...r, stepIds })} /></div>
      )}
    </li>
  );
}

export function GroupDialog({ group, others, bots, choices, onClose }: { group: GroupView; others: GroupView[]; bots: BotView[]; choices?: TelegramChoices; onClose: () => void }) {
  const [name, setName] = useState(group.name);
  const [rules, setRules] = useState<(GroupRule & { key: number })[]>(group.rules.map((r, key) => ({ ...r, key })));
  const [next, setNext] = useState(rules.length);
  const [chat, setChat] = useState<string | null>(null);
  const free = others.filter((g) => g.id !== group.id && g.chat !== null && !g.gone && !g.rules.length);
  const refresh = ['/telegram', '/directory'];
  const save = useSend(() => api.patch(`/telegram/groups/${group.id}`, { name: name.trim(), rules: rules.map(({ key: _key, ...r }) => r), ...(chat ? { chatFrom: chat } : {}) }), { refresh, done: tr('Сохранено'), onDone: onClose });
  const remove = useSend(() => api.del(`/telegram/groups/${group.id}`), { refresh, done: tr('Группа убрана'), onDone: onClose });
  const add = () => {
    const first = choices?.processes.find((p) => p.watch);
    setRules((l) => [...l, { key: next, processId: first?.id ?? null, stepIds: [], events: ['started'] }]);
    setNext(next + 1);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={group.name} about={tr('Пишет бот «{name}»', { name: bots.find((b) => b.id === group.botId)?.name ?? '' })}>
      <form className="tg-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <label className="input-field"><span>{tr('Название для своих')}</span><input className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {group.chat === null && (
          <div className="input-field">
            <span>{tr('Чат в Телеграме')}</span>
            {free.length ? <Select label={tr('Чат в Телеграме')} value={chat} options={free.map((g) => ({ value: g.id, label: g.chat! }))} onChange={setChat} /> : <p className="hint">{tr('Добавьте бота в нужный чат в Телеграме, и его можно будет выбрать здесь.')}</p>}
          </div>
        )}
        {rules.length ? <ul className="tg-cards">{rules.map((r) => <Rule key={r.key} r={r} choices={choices} onChange={(x) => setRules((l) => l.map((y) => (y.key === r.key ? { ...x, key: r.key } : y)))} onRemove={() => setRules((l) => l.filter((y) => y.key !== r.key))} />)}</ul> : <p className="hint">{tr('Правил нет, поэтому бот в этот чат сам не пишет. Писать в него может шаг процесса «Написать в Телеграм».')}</p>}
        <button type="button" className="btn tg-start" onClick={add}><Plus size={16} /> {tr('Добавить правило')}</button>
        <p className="hint">{tr('В сообщении будут номер заявки, название процесса и шага. Поля и суммы появятся, только если для процесса включены подробности.')}</p>
        {(save.error ?? remove.error) && <p className="form-error" role="alert">{(save.error ?? remove.error)!.message}</p>}
        <div className="dialog-actions">
          <ConfirmButton title={tr('Убрать группу «{name}»?', { name: group.name })} text={tr('Бот выйдет из этого чата и больше не будет туда писать.')} confirm={tr('Убрать')} disabled={remove.isPending} onConfirm={() => remove.mutate()}>{tr('Убрать группу')}</ConfirmButton>
          <button className="btn primary" disabled={save.isPending || rules.some((r) => !r.events.length)}>{tr('Сохранить')}</button>
        </div>
      </form>
    </Dialog>
  );
}
