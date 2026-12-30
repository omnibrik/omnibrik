import { Check, Copy as CopyIcon, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { LEVELS, widestLevel, type Extra, type KeyRights, type KeyView, type Level, type ScopeView } from '@crm/shared/operations';
import { Dialog, IconButton, Picker, Select } from '../../../ui/kit';
import { say } from '../../../ui/toast';

/** GET /keys */
export interface KeysReply {
  keys: KeyView[];
  scopes: ScopeView[];
  /** За каких агентов вошедший вправе отвечать. */
  agents: { id: string; name: string }[];
  /** Какие роли он может дать новому агенту. */
  roles: string[];
  /** Отдельные разрешения, которые что-то меняют в этой системе. */
  extras: Extra[];
}

export const when = (iso: string): string => {
  const d = new Date(iso);
  return d.toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
export const day = (iso: string): string => new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });

export function Copy({ text, label = tr('Скопировать'), primary }: { text: string; label?: string; primary?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      say(tr('Браузер не дал скопировать. Выделите текст и скопируйте вручную'));
    }
  };
  return <button type="button" className={primary ? 'btn primary' : 'btn small'} onClick={copy}>{done ? <Check size={15} /> : <CopyIcon size={15} />} {done ? tr('Скопировано') : label}</button>;
}

/** Ключ или секрет, который система показывает один раз. */
export function Once({ title, text, value, onClose }: { title: string; text: string; value: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={title} about={text}>
      <div className="api-card">
        <code className="api-once">{value}</code>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Готово')}</button>
          <Copy primary text={value} />
        </div>
      </div>
    </Dialog>
  );
}

/** Кусок кода с кнопкой копирования. */
export function Code({ text, label }: { text: string; label: string }) {
  return (
    <div className="api-code">
      <Copy text={text} />
      <pre tabIndex={0} aria-label={label}>{text}</pre>
    </div>
  );
}

export const Note = ({ kind, children }: { kind: 'warn' | 'danger'; children: ReactNode }) => <div className="api-note" data-kind={kind}>{children}</div>;

/** Что ключ может, одной строкой. */
export function rightsText(rights: KeyRights, scopes: ScopeView[]): string {
  const list = scopes.filter((s) => widestLevel(rights, s.id) !== 'none').map((s) => {
    const all = rights.scopes[s.id]['*'] ?? 'none';
    const own = Object.entries(rights.scopes[s.id]).filter(([id, l]) => id !== '*' && l !== all);
    const what = tr(LEVELS[all === 'none' ? widestLevel(rights, s.id) : all]).toLowerCase();
    if (!own.length) return `${s.name}: ${what}`;
    if (all !== 'none') return tr('{scope}: {what}, для {n} иначе', { scope: s.name, what, n: own.length });
    const names = own.slice(0, 3).map(([id]) => s.objects?.find((o) => o.id === id)?.name ?? '…').join(', ');
    return own.length > 3 ? tr('{scope} (только {names} и ещё {n}): {what}', { scope: s.name, names, n: own.length - 3, what }) : tr('{scope} (только {names}): {what}', { scope: s.name, names, what });
  });
  return list.length ? list.join(' · ') : tr('Пока ничего не может: разрешения не выбраны');
}

function ScopeRow({ scope, list, onChange }: { scope: ScopeView; list: Record<string, Level>; onChange: (list: Record<string, Level>) => void }) {
  const levels = scope.levels.map((l) => ({ value: l, label: tr(LEVELS[l]) }));
  const own = Object.entries(list).filter(([id]) => id !== '*');
  const all = list['*'] ?? 'none';
  const set = (id: string, level: Level) => onChange({ ...list, [id]: level });
  return (
    <div className="api-scope">
      <div className="api-scope-row">
        <span><b>{scope.name}</b><small>{scope.about}</small></span>
        <Select label={scope.name} value={all} options={levels} onChange={(l) => set('*', l)} />
      </div>
      {own.map(([id, level]) => {
        const name = scope.objects?.find((o) => o.id === id)?.name ?? tr('Удалено или закрыто');
        return (
          <div key={id} className="api-scope-row" data-own>
            <span>{name}</span>
            <Select label={name} value={level} options={levels} onChange={(l) => set(id, l)} />
            <IconButton label={tr('Убрать: {name}', { name })} side="left" onClick={() => onChange(Object.fromEntries(Object.entries(list).filter(([x]) => x !== id)))}><X size={15} /></IconButton>
          </div>
        );
      })}
      {!!scope.objects?.length && (
        <Picker label={tr('Настроить отдельно: {name}', { name: scope.name })} placeholder={own.length ? tr('Добавить ещё…') : all === 'none' ? tr('Открыть только некоторые…') : tr('Для некоторых иначе…')} value={[]}
          options={scope.objects.filter((o) => !(o.id in list)).map((o) => ({ value: o.id, label: o.name }))} onChange={([id]) => id && set(id, all === 'none' ? 'read' : 'none')} />
      )}
    </div>
  );
}
/** Разрешения по разделам. Подходит и для ключа, и для подключения ИИ-агента. */
export function RightsEditor({ rights, scopes, onChange }: { rights: KeyRights; scopes: ScopeView[]; onChange: (rights: KeyRights) => void }) {
  return (
    <div className="panel">
      {scopes.map((s) => <ScopeRow key={s.id} scope={s} list={rights.scopes[s.id] ?? {}} onChange={(list) => onChange({ ...rights, scopes: { ...rights.scopes, [s.id]: list } })} />)}
    </div>
  );
}
export const isEmpty = (rights: KeyRights, scopes: ScopeView[]): boolean => scopes.every((s) => widestLevel(rights, s.id) === 'none');

export function KeyState({ k }: { k: KeyView }) {
  const text = { active: tr('Работает'), expired: tr('Срок истёк'), revoked: tr('Отозван'), stopped: tr('Остановлен') }[k.state];
  return <span className="status" data-on={k.state === 'active' || undefined} data-bad={k.state === 'stopped' || k.state === 'expired' || undefined}>{text}</span>;
}
/** Поля, у которых есть вложенные ошибки (ips.0), показывают первую из них. */
export function FieldError({ fields, k }: { fields: Record<string, string> | undefined; k: string }) {
  const found = fields && Object.entries(fields).find(([x]) => x === k || x.startsWith(`${k}.`));
  return found ? <small className="form-error" role="alert">{found[1]}</small> : null;
}
