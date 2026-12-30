// Сервис SMS: заготовки, секрет и настоящая проверка до сохранения.
import { Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { SMS_PRESETS, type SmsService } from '@crm/shared/signin';
import { api, useGet, useSend } from '../../../app/api';
import { useUnsaved } from '../../../app/leave';
import { ConfirmButton, IconButton, Picker, Segmented } from '../../../ui/kit';

const EMPTY: SmsService = { url: '', method: 'POST', headers: [], body: '', secret: null, wrong: '' };

export function SmsForm({ saved }: { saved: SmsService | null }) {
  const [s, setS] = useState<SmsService | null>(saved);
  const [preset, setPreset] = useState('');
  const [phone, setPhone] = useState('');
  const { data: secrets } = useGet<{ name: string }[]>('/secrets');
  const save = useSend((sms: SmsService | null) => api.put('/settings/signin', { sms }), { refresh: ['/settings/signin', '/secrets', '/signin'], done: tr('Сохранено') });
  useUnsaved(!!s && JSON.stringify(s) !== JSON.stringify(saved));
  const test = useSend(() => api.post<{ ok: boolean; status: number; answer: string }>('/settings/signin/sms', { phone, service: s }));
  const set = (patch: Partial<SmsService>) => setS({ ...s!, ...patch });
  const header = (i: number, patch: Partial<SmsService['headers'][number]>) => set({ headers: s!.headers.map((h, n) => (n === i ? { ...h, ...patch } : h)) });
  const fields = { ...test.error?.fields, ...save.error?.fields };
  const error = (name: string) => {
    const text = fields[name] ?? fields[`sms.${name}`] ?? fields[`service.${name}`];
    return text && <small className="form-error" role="alert">{text}</small>;
  };
  const about = SMS_PRESETS.find((p) => p.id === preset)?.about;
  return (
    <section>
      <h2>{tr('Сервис SMS')}</h2>
      <p className="hint">{tr('Сообщения отправляет сервис, с которым договорилась компания. Выберите заготовку или впишите запрос из его документации.')}</p>
      <div className="row wrap presets">
        {SMS_PRESETS.map((p) => <button key={p.id} type="button" className="chip" aria-pressed={preset === p.id} onClick={() => { setPreset(p.id); setS({ ...p.service, body: tr(p.service.body), secret: s?.secret ?? null }); }}>{p.name}</button>)}
        <button type="button" className="chip" aria-pressed={!preset && !!s} onClick={() => { setPreset(''); setS(s ?? EMPTY); }}>{tr('Другой сервис')}</button>
      </div>
      {s && (
        <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(s); }}>
          {about && <p>{tr(about)}</p>}
          <div className="input-field">
            <span>{tr('Секрет')}</span>
            <Picker label={tr('Секрет')} placeholder={tr('Не нужен')} value={s.secret ? [s.secret] : []} options={(secrets ?? []).map((x) => ({ value: x.name, label: x.name }))} onChange={([v]) => set({ secret: v ?? null })} />
            <small className="hint">{tr('Ключ сервиса хранится зашифрованным. В запросе вместо него пишут {{secret}}.')} <Link href="/settings/secrets">{tr('Добавить секрет')}</Link></small>
            {error('secret')}
          </div>
          <div className="input-field"><span>{tr('Метод')}</span><div><Segmented label={tr('Метод')} value={s.method} options={[{ value: 'POST', label: 'POST' }, { value: 'GET', label: 'GET' }]} onChange={(method) => set({ method })} /></div></div>
          <label className="input-field"><span>{tr('Адрес')}</span><input className="input" required spellCheck={false} placeholder="https://" value={s.url} onChange={(e) => set({ url: e.target.value })} aria-invalid={!!error('url') || undefined} />{error('url')}</label>
          <div className="input-field">
            <span>{tr('Заголовки')}</span>
            {s.headers.map((h, i) => (
              <div key={i} className="row header-row">
                <input className="input" aria-label={tr('Имя заголовка')} spellCheck={false} value={h.name} onChange={(e) => header(i, { name: e.target.value })} />
                <input className="input" aria-label={tr('Значение заголовка')} spellCheck={false} value={h.value} onChange={(e) => header(i, { value: e.target.value })} />
                <IconButton label={tr('Убрать заголовок')} onClick={() => set({ headers: s.headers.filter((_, n) => n !== i) })}><X size={15} /></IconButton>
              </div>
            ))}
            <button type="button" className="add" onClick={() => set({ headers: [...s.headers, { name: '', value: '' }] })}><Plus size={15} /> {tr('Заголовок⟨http⟩')}</button>
          </div>
          {s.method === 'POST' && (
            <label className="input-field">
              <span>{tr('Тело запроса')}</span>
              <textarea className="input code-area" rows={3} spellCheck={false} value={s.body} onChange={(e) => set({ body: e.target.value })} aria-invalid={!!error('body') || undefined} />
              <small className="hint">{tr('Подставим: {{phone}} номер с плюсом, {{number}} только цифры, {{code}} код, {{secret}} секрет. Пишите значения как есть, система сама их закодирует.')}</small>
              {error('body')}
            </label>
          )}
          {s.method === 'GET' && error('body')}
          <label className="input-field"><span>{tr('Признак ошибки в ответе')}</span><input className="input" spellCheck={false} value={s.wrong} onChange={(e) => set({ wrong: e.target.value })} /><small className="hint">{tr('Некоторые сервисы отвечают «всё хорошо», а причину отказа пишут внутри. Если этот текст найдётся в ответе, SMS считается неотправленной.')}</small></label>

          <div className="input-field">
            <span>{tr('Проверка')}</span>
            <div className="row">
              <input className="input" type="tel" aria-label={tr('Телефон для проверки')} placeholder="+1 202 555 01 23" value={phone} onChange={(e) => setPhone(e.target.value)} />
              <button type="button" className="btn" disabled={test.isPending || !phone || !s.url} onClick={() => test.mutate()}>{test.isPending ? tr('Отправляем…') : tr('Проверить')}</button>
            </div>
            {error('phone') || <small className="hint">{tr('Придёт настоящая SMS с кодом 123456, он ничего не открывает.')}</small>}
          </div>
          {test.data && (
            <div className="sms-answer" role="status">
              <b>{test.data.ok ? tr('Сервис принял сообщение. Проверьте телефон.') : tr('Сервис не принял сообщение, код ответа {status}', { status: String(test.data.status) })}</b>
              {test.data.answer && <code>{test.data.answer}</code>}
            </div>
          )}
          <div className="row wrap">
            <button className="btn primary" disabled={save.isPending}>{tr('Сохранить сервис')}</button>
            {saved && <ConfirmButton title={tr('Отключить сервис SMS?')} text={tr('Коды по SMS перестанут приходить. Кто пользуется только ими, войдёт запасным кодом или через администратора.')} confirm={tr('Отключить')} onConfirm={() => save.mutate(null)}>{tr('Отключить')}</ConfirmButton>}
          </div>
        </form>
      )}
    </section>
  );
}
