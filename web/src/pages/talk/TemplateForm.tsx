// Одобренный шаблон: единственное, что сервис примет, когда клиент ещё не писал или давно молчит.
import { Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { templateText, type MessageTemplate } from '@crm/shared/talk';
import { useGet, useSend } from '../../app/api';
import { Select } from '../../ui/kit';

export interface PickedTemplate { id: string; values: string[] }
/** query: чьи шаблоны, адрес GET /inbox/templates. */
export function TemplateForm({ query, onSend }: { query: Record<string, string>; onSend: (t: PickedTemplate) => Promise<unknown> }) {
  const { data, error } = useGet<MessageTemplate[]>(`/inbox/templates?${new URLSearchParams(query)}`);
  const [picked, setPicked] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const t = data?.find((x) => x.id === picked) ?? data?.[0];
  const list = t?.fields.map((_, i) => values[`${t.id}:${i}`] ?? '') ?? [];
  const send = useSend(() => onSend({ id: t!.id, values: list.map((v) => v.trim()) }), { onDone: () => setValues({}) });
  if (error) return <p className="form-error" role="alert">{error.message}</p>;
  if (!data) return <p className="hint" role="status">{tr('Загружаем…')}</p>;
  if (!t) return <p className="hint">{tr('Одобренных шаблонов у этого подключения ещё нет. Их добавляет администратор.')}</p>;
  return (
    <form className="template-form" onSubmit={(e: FormEvent) => { e.preventDefault(); e.stopPropagation(); if (!send.isPending) send.mutate(); }}>
      <Select label={tr('Шаблон')} value={t.id} options={data.map((x) => ({ value: x.id, label: data.some((y) => y !== x && y.name === x.name) ? `${x.name}, ${x.lang}` : x.name }))} onChange={setPicked} />
      {t.fields.map((name, i) => <label key={`${t.id}:${i}`} className="input-field"><span>{name}</span><input className="input" required maxLength={1000} value={list[i]} onChange={(e) => setValues({ ...values, [`${t.id}:${i}`]: e.target.value })} /></label>)}
      <p className="template-look">{templateText(t.text, list.map((v, i) => v.trim() || `[${t.fields[i]}]`))}</p>
      <div className="talk-tools"><button type="submit" className="btn primary" disabled={send.isPending || list.some((v) => !v.trim())}><Send size={15} /> {send.isPending ? tr('Отправляем…') : tr('Отправить шаблон')}</button></div>
    </form>
  );
}
