// Старт «Из другого сервиса»: поймать пробное сообщение, выбрать нужные значения, условия, защита от повторов, проверка отправителя.
import { ClipboardPaste, History, Plus, Radio, Wand2, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { HookView } from '@crm/shared/builder';
import { needsValue, OPS, type Json, type Op } from '@crm/shared/fields';
import { splitPath, suggestOnce, suggestSign, type HookLeaf } from '@crm/shared/hook';
import { locale, tr } from '@crm/shared/i18n';
import type { FormField, HookRule, HookSign, HookStart, ProcessDef } from '@crm/shared/process';
import { api, useGet, useSend } from '../../../../app/api';
import { useCan, useDirectory } from '../../../../app/session';
import { Dialog, Field, IconButton, Select, TextField, Toggle } from '../../../../ui/kit';
import { SecretDialog } from '../../../settings/Secrets';
import { useStore } from '../../store';
import { HookLog } from './HookLog';
import { Mapping } from './Mapping';
import { withTake } from './model';
import './hook.css';

export type HookPatch = (patch: Partial<ProcessDef>, key?: string) => void;
export const whenText = (iso: string): string => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Путь словами: customer › phone. */
export const pathText = (path: string): string => splitPath(path).map((s) => (typeof s === 'string' ? ({ '@headers': tr('заголовок'), '@query': tr('адрес'), '@body': tr('всё сообщение') }[s] ?? s) : 'any' in s ? tr('каждый') : s.is)).join(' › ');
export const leafName = (l: HookLeaf): string => (l.place ? `${pathText(l.path)}` : l.name || pathText(l.path));

export function HookForm({ start, form, onChange }: { start: HookStart; form: FormField[]; onChange: HookPatch }) {
  const item = useStore((s) => s.item)!;
  // Сервер ждёт сообщение для сохранённого черновика, поэтому вид запуска должен дойти до него.
  const saved = useStore((s) => s.stored?.def.start.kind === 'webhook');
  const url = `/processes/${item.id}/hook`;
  const view = useGet<HookView>(saved ? url : null, { refetchInterval: (q) => (q.state.data?.waits ? 5000 : false) }).data;
  const [open, setOpen] = useState<'map' | 'paste' | 'log' | null>(null);
  // Сообщение пришло, пока на это окно смотрят: сразу показываем, что в нём.
  const waited = useRef<{ at: string | null } | null>(null);
  useEffect(() => {
    if (!view) return;
    const at = view.sample?.at ?? null;
    if (waited.current && !view.waits && at !== waited.current.at) setOpen((now) => now ?? 'map');
    waited.current = view.waits ? { at } : null;
  }, [view]);
  const fresh = [url, `/processes/${item.id}/link`];
  const wait = useSend((on: boolean) => api.post<HookView>(`${url}/wait`, { on }), { refresh: fresh });
  const set = (patch: Partial<HookStart>, key?: string) => onChange({ start: { ...start, ...patch } }, key);
  const take = start.take ?? [];
  const sample = view?.sample ?? null;
  const leaves = sample?.leaves ?? [];
  const fields = form.filter((f) => take.some((t) => t.field === f.id));
  return (
    <div className="hook">
      <Field q={tr('Что присылает сервис?')} hint={sample || take.length ? undefined : tr('Поймайте одно сообщение: CRM покажет, что в нём, и вы мышкой выберете, что в какое поле положить.')}>
        {view?.waits ? (
          <div className="hook-wait" role="status">
            <Radio size={18} aria-hidden />
            <span>
              <b>{tr('Ждём сообщение')}</b>
              <small>{tr('До {time}. Вставьте адрес в сервис и сделайте пробный заказ или нажмите там «Отправить тест».', { time: new Date(view.waits).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) })}</small>
              {view.probe && <small>{tr('Сервис уже проверил адрес, CRM ему ответила. Ждём само сообщение.')}</small>}
            </span>
            <button type="button" className="btn small" disabled={wait.isPending} onClick={() => wait.mutate(false)}>{tr('Не ждать')}</button>
          </div>
        ) : (
          <>
            {sample && (
              <div className="hook-got">
                <span><b>{tr('Пробное сообщение есть')}</b><small>{whenText(sample.at)}{sample.signed && ` · ${sample.signed === 'ok' ? tr('подпись верная') : tr('подпись не сошлась')}`}</small></span>
                <button type="button" className="btn primary small" onClick={() => setOpen('map')}><Wand2 size={15} /> {tr('Выбрать, что куда положить')}</button>
              </div>
            )}
            <div className="row wrap">
              <button type="button" className={sample ? 'btn small' : 'btn primary small'} disabled={!saved || wait.isPending} onClick={() => wait.mutate(true)}><Radio size={15} /> {sample ? tr('Поймать ещё раз') : tr('Поймать пробный')}</button>
              <button type="button" className="btn small" disabled={!saved} onClick={() => setOpen('paste')}><ClipboardPaste size={15} /> {tr('Вставить пример')}</button>
            </div>
          </>
        )}
        {fields.length > 0 && (
          <ul className="hook-list">
            {fields.map((f) => (
              <li key={f.id}>
                <span><b>{f.name || tr('Без названия')}</b><small>{take.filter((t) => t.field === f.id).map((t) => pathText(t.path)).join(' + ')}</small></span>
                <IconButton label={tr('Не брать «{name}»', { name: f.name })} side="left" onClick={() => onChange({ start: withTake(start, take.filter((t) => t.field !== f.id)) })}><X size={15} /></IconButton>
              </li>
            ))}
          </ul>
        )}
        {!take.length && (
          <details className="hook-dev">
            <summary>{tr('Для разработчика')}</summary>
            <p className="hint">{form.length ? tr('Пока ничего не выбрано, CRM ждёт простой JSON. Ключи в нём: названия полей формы ниже, например {example}', { example: `{"${form[0].name}": "…"}` }) : tr('Пока ничего не выбрано, CRM ждёт простой JSON. Ключи в нём: названия полей формы ниже')}</p>
          </details>
        )}
        <button type="button" className="link hook-log-link" onClick={() => setOpen('log')}><History size={14} /> {tr('Журнал сообщений')}{!!view?.failed && <span className="count" title={tr('Не принято за сутки')}>{view.failed}</span>}</button>
      </Field>
      <Accept start={start} leaves={leaves} onChange={set} />
      <Once start={start} leaves={leaves} onChange={set} />
      <Sign start={start} hidden={sample?.hidden ?? []} onChange={set} />
      <Check start={start} probe={view?.probe ?? null} onChange={set} />
      {open === 'paste' && <Paste url={url} onClose={() => setOpen(null)} onDone={() => setOpen('map')} />}
      {open === 'map' && sample && <Mapping url={url} sample={sample} start={start} form={form} onChange={onChange} onClose={() => setOpen(null)} />}
      {open === 'log' && <HookLog url={url} published={item.published !== null} onSample={() => setOpen('map')} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Paste({ url, onClose, onDone }: { url: string; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const save = useSend(() => api.put<HookView>(`${url}/sample`, { text }), { refresh: [url], onDone });
  const wrong = save.error?.fields.text;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Вставить пример сообщения')} about={tr('Скопируйте пример из справки сервиса или из его журнала отправок. Подойдёт JSON, обычная форма вида a=1&b=2 и запрос целиком, вместе с заголовками.')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <textarea className="input hook-paste" rows={12} autoFocus spellCheck={false} aria-label={tr('Пример сообщения')} placeholder={'{"customer": {"name": "…", "phone": "…"}}'} value={text} aria-invalid={!!wrong || undefined} aria-describedby={wrong ? 'hook-paste-wrong' : undefined} onChange={(e) => { setText(e.target.value); if (wrong) save.reset(); }} />
        {wrong && <p id="hook-paste-wrong" className="form-error" role="alert">{wrong}</p>}
        <div className="dialog-actions"><button className="btn primary" disabled={!text.trim() || save.isPending}>{tr('Разобрать')}</button></div>
      </form>
    </Dialog>
  );
}

// ——— Какие сообщения брать ———

const RULE_OPS: Op[] = ['eq', 'ne', 'in', 'has', 'gt', 'gte', 'lt', 'lte', 'filled', 'empty'];
const single = (l: HookLeaf): boolean => l.kind !== 'rows';
/** Путь выбирают из пробного сообщения, а без него вписывают. */
function PathField({ label, value, leaves, onChange }: { label: string; value: string; leaves: HookLeaf[]; onChange: (path: string, leaf?: HookLeaf) => void }) {
  const list = leaves.filter(single);
  if (!list.length) return <TextField label={label} placeholder="order.status" value={value} onChange={onChange} />;
  const known = !value || list.some((l) => l.path === value);
  return <Select label={label} placeholder={tr('Выберите значение')} value={value || null} options={[...(known ? [] : [{ value, label: tr('{path}, в примере его нет', { path: pathText(value) }) }]), ...list.map((l) => ({ value: l.path, label: l.text && !l.shut ? `${leafName(l)}: ${l.text.slice(0, 40)}` : leafName(l) }))]} onChange={(path) => onChange(path, list.find((l) => l.path === path))} />;
}
/** Значение из примера сразу стоит в условии: остаётся согласиться или поправить. */
const exampleOf = (l: HookLeaf): string | undefined => (l.shut || !l.text || l.text.length > 100 ? undefined : l.kind === 'bool' ? String(l.text === tr('да')) : l.text);
function Accept({ start, leaves, onChange }: { start: HookStart; leaves: HookLeaf[]; onChange: (patch: Partial<HookStart>, key?: string) => void }) {
  const rules = start.accept ?? [];
  const put = (accept: HookRule[], key?: string) => onChange({ accept: accept.length ? accept : undefined }, key);
  const edit = (i: number, patch: Partial<HookRule>, key?: string) => put(rules.map((x, k) => (k === i ? { ...x, ...patch } : x)), key);
  return (
    <Field q={tr('Какие сообщения брать?')} hint={rules.length ? tr('Подходит сообщение, для которого верно всё сразу. Остальные отмечаются в журнале пропущенными.') : undefined}>
      {!rules.length && <p className="hint">{tr('Берутся все. Если сервис пишет и о другом, добавьте условие: например, только оплаченные заказы.')}</p>}
      {rules.map((x, i) => (
        <div key={i} className="rule">
          <div className="rule-row">
            <PathField label={tr('Значение из сообщения')} value={x.path} leaves={leaves} onChange={(path, leaf) => edit(i, { path, ...(leaf && needsValue(x.op) ? { value: exampleOf(leaf) } : {}) }, `hook-rule-${i}`)} />
            <IconButton label={tr('Убрать условие')} side="left" onClick={() => put(rules.filter((_, k) => k !== i))}><X size={15} /></IconButton>
          </div>
          <Select label={tr('Сравнение')} value={x.op} options={RULE_OPS.map((o) => ({ value: o, label: OPS[o] }))} onChange={(op) => edit(i, { op, value: needsValue(op) ? x.value : undefined })} />
          {needsValue(x.op) && <TextField label={tr('С чем сравнить')} placeholder={x.op === 'in' ? tr('через запятую: paid, done') : 'paid'} value={typeof x.value === 'object' || x.value === undefined ? '' : String(x.value)} onChange={(value: string) => edit(i, { value: value as Json }, `hook-value-${i}`)} />}
        </div>
      ))}
      <button type="button" className="add" onClick={() => put([...rules, { path: '', op: 'eq' }])}><Plus size={15} /> {tr('Условие')}</button>
    </Field>
  );
}

// ——— Повторы ———

function Once({ start, leaves, onChange }: { start: HookStart; leaves: HookLeaf[]; onChange: (patch: Partial<HookStart>, key?: string) => void }) {
  const guess = suggestOnce(leaves);
  return (
    <Field q={tr('Одно и то же пришло дважды?')} hint={tr('Сервисы повторяют сообщение, если ответ задержался. По номеру заказа или события CRM узнаёт повтор и вторую заявку не начинает.')}>
      <Toggle on={start.once !== undefined} onChange={(on) => onChange({ once: on ? (guess ?? 'id') : undefined })}>{tr('Не начинать вторую заявку')}</Toggle>
      {start.once !== undefined && <PathField label={tr('Где номер')} value={start.once} leaves={leaves.filter((l) => !['list', 'bool'].includes(l.kind))} onChange={(once) => onChange({ once }, 'hook-once')} />}
    </Field>
  );
}

// ——— Отправитель ———

function SecretPick({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const d = useDirectory();
  const settings = useCan('settings');
  const [fresh, setFresh] = useState(false);
  return (
    <>
      {d.secrets.length > 0 && <Select label={tr('Секрет')} placeholder={value ? tr('Секрета больше нет, выберите другой') : tr('Выберите секрет')} value={value || null} options={d.secrets.map((s) => ({ value: s, label: s }))} onChange={onChange} />}
      {settings ? <button type="button" className="add" onClick={() => setFresh(true)}><Plus size={15} /> {tr('Добавить секрет')}</button> : !d.secrets.length && <p className="hint">{tr('Секретов пока нет. Их добавляет администратор в «Настройках».')}</p>}
      {fresh && <SecretDialog secret={null} onClose={() => setFresh(false)} onSaved={onChange} />}
    </>
  );
}
const WAYS: { value: HookSign['way']; label: () => string; about: () => string }[] = [
  { value: 'hmac', label: () => tr('Подпись тела (HMAC)'), about: () => tr('Сервис шлёт подпись в отдельном заголовке. Так делают GitHub, Shopify и многие другие.') },
  { value: 'timed', label: () => tr('Время и подпись вместе'), about: () => tr('В одном заголовке приходит t=…,v1=…, как у Stripe. Старше пяти минут не принимается.') },
  { value: 'standard', label: () => 'Standard Webhooks', about: () => tr('Заголовки webhook-id, webhook-timestamp и webhook-signature. Секрет обычно начинается с whsec_.') },
  { value: 'word', label: () => tr('Секретное слово'), about: () => tr('Сервис присылает одно и то же слово, а CRM сверяет его с секретом.') },
];
function Sign({ start, hidden, onChange }: { start: HookStart; hidden: string[]; onChange: (patch: Partial<HookStart>, key?: string) => void }) {
  const s = start.sign ?? null;
  const guess = suggestSign(hidden);
  const secret = s?.secret ?? '';
  const fresh = (way: HookSign['way']): HookSign => {
    if (guess?.way === way) return { ...guess, secret } as HookSign;
    return way === 'hmac' ? { way, secret, header: 'X-Signature', algo: 'sha256' } : way === 'timed' ? { way, secret, header: 'Stripe-Signature' } : way === 'standard' ? { way, secret } : { way, secret, in: 'header', name: 'X-Secret-Token' };
  };
  const put = (patch: object, key?: string) => onChange({ sign: { ...s, ...patch } as HookSign }, key);
  return (
    <Field q={tr('Проверять отправителя?')} hint={tr('Адрес случайный, подобрать его нельзя, но он может попасть в чужие руки. С проверкой CRM примет только сообщения самого сервиса.')}>
      <Toggle on={!!s} onChange={(on) => onChange({ sign: on ? fresh(guess?.way ?? 'hmac') : undefined })}>{tr('Принимать только проверенные')}</Toggle>
      {s && (
        <>
          <Select label={tr('Как сервис себя подтверждает')} value={s.way} options={WAYS.map((w) => ({ value: w.value, label: w.label() }))} onChange={(way) => onChange({ sign: fresh(way) })} />
          <p className="hint">{WAYS.find((w) => w.value === s.way)!.about()}</p>
          <SecretPick value={s.secret} onChange={(name) => put({ secret: name })} />
          {(s.way === 'hmac' || s.way === 'timed') && <TextField label={tr('Заголовок с подписью')} placeholder="X-Signature" value={s.header} onChange={(header) => put({ header }, 'hook-header')} />}
          {s.way === 'hmac' && (
            <>
              <Select label={tr('Способ подписи')} value={s.algo} options={[{ value: 'sha256', label: 'HMAC SHA-256' }, { value: 'sha512', label: 'HMAC SHA-512' }, { value: 'sha1', label: 'HMAC SHA-1' }]} onChange={(algo) => put({ algo })} />
              <Toggle on={s.over !== undefined} onChange={(on) => put(on ? { over: '{time}.{body}', time: 'X-Timestamp' } : { over: undefined, time: undefined })}>{tr('Подписано не только само сообщение')}</Toggle>
              {s.over !== undefined && (
                <>
                  <TextField label={tr('Что подписано')} placeholder="v0:{time}:{body}" value={s.over} onChange={(over) => put({ over }, 'hook-over')} />
                  <TextField label={tr('Заголовок со временем')} placeholder="X-Timestamp" value={s.time ?? ''} onChange={(time) => put({ time }, 'hook-time')} />
                </>
              )}
            </>
          )}
          {s.way === 'word' && (
            <>
              <Select label={tr('Где приходит слово')} value={s.in} options={[{ value: 'header', label: tr('В заголовке') }, { value: 'query', label: tr('В адресе после знака «?»') }, { value: 'body', label: tr('В самом сообщении') }]} onChange={(where) => put({ in: where })} />
              <TextField label={tr('Под каким именем')} placeholder={s.in === 'header' ? 'X-Secret-Token' : 'secret'} value={s.name} onChange={(name) => put({ name }, 'hook-name')} />
            </>
          )}
        </>
      )}
    </Field>
  );
}

// ——— Проверка адреса ———

function Check({ start, probe, onChange }: { start: HookStart; probe: HookView['probe']; onChange: (patch: Partial<HookStart>, key?: string) => void }) {
  const c = start.check ?? null;
  const on = () => onChange({ check: { echo: probe ? probe.echo : 'hub.challenge', ...(probe?.word ? { word: { name: probe.word, secret: '' } } : {}) } });
  const put = (patch: object, key?: string) => onChange({ check: { ...c!, ...patch } }, key);
  return (
    <Field q={tr('Сервис проверяет адрес?')} hint={c ? undefined : tr('Некоторые сервисы сначала открывают адрес и ждут ответа, иначе не дают его сохранить.')}>
      {probe && !c && <p className="hook-note">{tr('Этот сервис проверял адрес, пока CRM ждала сообщение. Включите ответ, чтобы проверка проходила и дальше.')}</p>}
      <Toggle on={!!c} onChange={(next) => (next ? on() : onChange({ check: undefined }))}>{tr('Отвечать на проверку')}</Toggle>
      {c && (
        <>
          <Toggle on={c.echo !== null} onChange={(next) => put({ echo: next ? 'hub.challenge' : null })}>{tr('Сервис ждёт в ответ значение из адреса')}</Toggle>
          {c.echo !== null && <TextField label={tr('Какое значение вернуть')} placeholder="hub.challenge" value={c.echo} onChange={(echo) => put({ echo }, 'hook-echo')} />}
          <Toggle on={!!c.word} onChange={(next) => put({ word: next ? { name: 'hub.verify_token', secret: '' } : undefined })}>{tr('Вместе с проверкой приходит секретное слово')}</Toggle>
          {c.word && (
            <>
              <TextField label={tr('Под каким именем')} placeholder="hub.verify_token" value={c.word.name} onChange={(name) => put({ word: { ...c.word!, name } }, 'hook-word')} />
              <SecretPick value={c.word.secret} onChange={(name) => put({ word: { ...c.word!, secret: name } })} />
            </>
          )}
        </>
      )}
    </Field>
  );
}
