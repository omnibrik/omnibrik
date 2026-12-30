import { useMemo, useState } from 'react';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { textRefs, type HttpStep } from '@crm/shared/process';
import { api, useSend } from '../../../app/api';
import { Field, TextField } from '../../../ui/kit';
import { useCtx } from './context';

interface Reply {
  status: number;
  text: string;
  saved: { name: string; path: string; value: Json }[];
}
const START: Record<string, string> = { number: '10', money: '1000', date: '2026-12-29', currency: 'USD' };

/** Настоящий запрос на вымышленных значениях: видно, что ответит сервис и что из ответа сохранится. */
export function HttpTest({ step }: { step: HttpStep }) {
  const { ctx } = useCtx();
  const refs = useMemo(() => textRefs([step.url, step.body, ...step.headers.map((h) => h.value)].join('\n')).filter((r) => r !== 'secret'), [step]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const value = (ref: string) => typed[ref] ?? START[ctx.field(ref)?.type ?? ''] ?? tr('пример');
  const send = useSend(() => {
    const numeric = (ref: string) => ['number', 'money'].includes(ctx.field(ref)?.type ?? '') && value(ref).trim() !== '' && !Number.isNaN(Number(value(ref)));
    return api.post<Reply>('/processes/http-test', { step, values: Object.fromEntries(refs.map((r) => [r, numeric(r) ? Number(value(r)) : value(r)])) });
  });
  return (
    <Field q={tr('Проверить запрос')} hint={tr('Запрос уйдёт в сервис по-настоящему, но с вымышленными значениями')}>
      {refs.map((r) => (
        <label key={r} className="run-field">
          <span>{ctx.field(r)?.name ?? tr('Удалённое поле')}</span>
          <TextField label={ctx.field(r)?.name ?? r} value={value(r)} onChange={(v) => setTyped({ ...typed, [r]: v })} />
        </label>
      ))}
      <button type="button" className="btn" disabled={send.isPending || !/^https?:\/\/\S/.test(step.url)} onClick={() => send.mutate()}>{send.isPending ? tr('Ждём ответ…') : tr('Проверить')}</button>
      {send.data && (
        <div className="http-reply" aria-live="polite">
          <b data-bad={send.data.status >= 400 || undefined}>{send.data.status >= 400 ? tr('Ответ {status}: сервис отказал', { status: String(send.data.status) }) : tr('Ответ {status}', { status: String(send.data.status) })}</b>
          {send.data.saved.map((s, i) => <p key={i}>{s.name || s.path}: {s.value === null ? tr('не найдено в ответе') : typeof s.value === 'object' ? JSON.stringify(s.value) : String(s.value)}</p>)}
          <pre>{send.data.text || tr('Пустой ответ')}</pre>
        </div>
      )}
    </Field>
  );
}
