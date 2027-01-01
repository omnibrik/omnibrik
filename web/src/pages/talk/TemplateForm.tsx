// Одобренный шаблон: единственное, что сервис примет, когда клиент ещё не писал или давно молчит.
import { Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { cutText, isNamePlace, templateText, type MessageTemplate } from '@crm/shared/talk';
import { useGet, useSend } from '../../app/api';
import { Select } from '../../ui/kit';

export interface PickedTemplate { id: string; values: string[] }
const DOTS = '…';
/** Начало шаблона для списка: по одному имени вроде «order status 2» шаблоны не различить. */
export const templateHint = (t: MessageTemplate): string => cutText(templateText(t.text, t.fields.map(() => DOTS)).replace(/\s+/g, ' '), 90);
/** Каким шаблон увидит клиент: незаполненное место многоточием, кнопки кнопками. */
export function TemplateLook({ t, values }: { t: MessageTemplate; values: string[] }) {
  const said = templateText(t.text, t.fields.map((_, i) => values[i]?.trim() || DOTS));
  // В тексте кнопки стоят последним куском, а здесь они нарисованы.
  const at = t.buttons?.length ? said.lastIndexOf('\n\n') : -1;
  return (
    <div className="template-look">
      <p>{at < 0 ? said : said.slice(0, at)}</p>
      {at >= 0 && <ul aria-label={tr('Кнопки под сообщением')}>{t.buttons!.map((b) => <li key={b.text}>{b.text}</li>)}</ul>}
    </div>
  );
}
/** query: чьи шаблоны, адрес GET /inbox/templates. name: имя клиента, оно само встаёт в приветствие. */
export function TemplateForm({ query, name, onSend }: { query: Record<string, string>; name?: string; onSend: (t: PickedTemplate) => Promise<unknown> }) {
  const { data, error } = useGet<MessageTemplate[]>(`/inbox/templates?${new URLSearchParams(query)}`);
  const [picked, setPicked] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const t = data?.find((x) => x.id === picked) ?? data?.[0];
  // Вместо имени бывают телефон, адрес или точки: таким к человеку не обращаются.
  const called = name && /\p{L}/u.test(name) && !name.includes('@') ? name : '';
  const list = t?.fields.map((_, i) => values[`${t.id}:${i}`] ?? (isNamePlace(t.text, i + 1) ? called : '')) ?? [];
  const send = useSend(() => onSend({ id: t!.id, values: list.map((v) => v.trim()) }), { onDone: () => setValues({}) });
  if (error) return <p className="form-error" role="alert">{error.message}</p>;
  if (!data) return <p className="hint" role="status">{tr('Загружаем…')}</p>;
  if (!t) return <p className="hint">{tr('Одобренных шаблонов у этого подключения ещё нет. Их добавляет администратор.')}</p>;
  return (
    <form className="template-form" onSubmit={(e: FormEvent) => { e.preventDefault(); e.stopPropagation(); if (!send.isPending) send.mutate(); }}>
      <Select label={tr('Шаблон')} value={t.id} options={data.map((x) => ({ value: x.id, label: data.some((y) => y !== x && y.name === x.name) ? `${x.name}, ${x.lang}` : x.name, hint: templateHint(x) }))} onChange={setPicked} />
      {t.fields.map((title, i) => <label key={`${t.id}:${i}`} className="input-field"><span>{title}</span><input className="input" required maxLength={1000} placeholder={t.examples?.[i] ? tr('Например, {example}', { example: t.examples[i] }) : undefined} value={list[i]} onChange={(e) => setValues({ ...values, [`${t.id}:${i}`]: e.target.value })} /></label>)}
      <TemplateLook t={t} values={list} />
      <div className="talk-tools"><button type="submit" className="btn primary" disabled={send.isPending || list.some((v) => !v.trim())}><Send size={15} /> {send.isPending ? tr('Отправляем…') : tr('Отправить шаблон')}</button></div>
    </form>
  );
}
