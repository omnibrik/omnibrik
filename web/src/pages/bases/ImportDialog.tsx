// Импорт: файл → колонки → проверка → перенос. До последней кнопки в базе ничего не меняется.
import { Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FIELD_TYPES, type FieldType } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { api, refresh, useGet, useSend, type ApiFail } from '../../app/api';
import { Dialog, Picker, Radios, Select, Toggle } from '../../ui/kit';
import { timeZone, type BaseInfo } from './data';
import { rich } from '../../ui/rich';

interface Uploaded { id: string; name: string; total: number; columns: { index: number; name: string; samples: string[]; fieldId: string | null; type: FieldType }[] }
/** n вместо номера строки: сколько таких строк. Какие именно, сервер не говорит, потому что поле скрыто. value: что стоит в файле, только до переноса. */
interface Problem { line: number; column: string; message: string; n?: number; value?: string }
/** Строка файла, которая уже есть: same повторяет строку файла, no есть в базе. */
interface Twin { line: number; same?: number; no?: number }
interface Checked { create: number; update: number; skip: number; errorCount: number; errors: Problem[]; twins: Twin[] }
interface State { id: string; status: 'ready' | 'running' | 'done' | 'failed'; done: number; total: number; error: string | null; report: { created: number; updated: number; skipped: number; errorCount: number; errors: Problem[]; twins?: Twin[] } | null }
type Mode = 'create' | 'skip' | 'update';
/** Куда идёт колонка: id поля, 'new' или null (не переносить). */
type Target = { to: string | null; type: FieldType; name: string };

const ROWS: [string, string, string] = ['строка', 'строки', 'строк'];
const NEW_TYPES: FieldType[] = ['text', 'long', 'number', 'money', 'date', 'datetime', 'list', 'multi', 'bool', 'phone', 'email', 'url', 'currency', 'user', 'team', 'secret'];

/** before: перенос ещё не начат, и колонке можно выбрать другой тип. */
function Problems({ list, total, before }: { list: Problem[]; total: number; before?: boolean }) {
  if (!total) return null;
  return (
    <div className="problems">
      <p><b>{count(total, ['строка с ошибкой', 'строки с ошибками', 'строк с ошибками'])}</b> <span className="hint">{before ? tr('Такие строки не перенесутся. Исправьте файл и загрузите его ещё раз или выберите колонке другой тип: в «Текст» переносится всё.') : tr('Такие строки не перенеслись. Исправьте их в файле и загрузите его ещё раз.')}</span></p>
      <div className="problems-list">
        {list.map((e, i) => <p key={i}><span className="hint">{e.n ? count(e.n, ROWS) : tr('Строка {line}', { line: e.line })}{e.column && `, ${e.column}`}:</span> {e.value ? tr('«{name}»: {error}', { name: e.value, error: e.message }) : e.message}</p>)}
        {list.some((e) => e.n) && <p className="hint">{tr('Какие это строки, не показано: файл сверяли с полем, значения которого от вас скрыты. Номера строк видит тот, кому открыто скрытое.')}</p>}
        {list.length >= 200 && <p className="hint">{tr('Показаны первые 200 ошибок.')}</p>}
      </div>
    </div>
  );
}

function Twins({ list, total }: { list: Twin[]; total: number }) {
  if (!list.length) return null;
  return (
    <div className="problems">
      <p><b>{count(total, ['строка повторяется', 'строки повторяются', 'строк повторяются'])}</b> <span className="hint">{tr('Они уже есть в базе или встретились в файле раньше.')}</span></p>
      <div className="problems-list">
        {list.map((x) => (
          <p key={x.line}><span className="hint">{tr('Строка {line}', { line: x.line })}:</span> {x.same ? tr('повторяет строку {same} этого файла', { same: x.same }) : x.no ? tr('уже есть в базе, № {no}', { no: x.no }) : tr('уже есть в базе, но вам эта строка не видна')}</p>
        ))}
        {list.length >= 200 && <p className="hint">{tr('Показаны первые 200 повторов.')}</p>}
      </div>
    </div>
  );
}

export function ImportDialog({ base, onClose }: { base: BaseInfo; onClose: () => void }) {
  const [file, setFile] = useState<Uploaded | null>(null);
  const [targets, setTargets] = useState<Target[]>([]);
  const [mode, setMode] = useState<Mode>('create');
  const [dedupe, setDedupe] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [running, setRunning] = useState(false);
  // Окно длинное, а на телефоне тем более: итог проверки иначе остался бы ниже экрана.
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => { if (checked) result.current?.scrollIntoView({ block: 'start' }); }, [checked]);

  const writable = base.fields.filter((f) => base.writable.includes(f.id) && f.type !== 'file');
  // Повторы ищут и по новому полю: в базе его ещё нет, зато они бывают внутри файла.
  const keys = [...writable.filter((f) => targets.some((t) => t.to === f.id)), ...targets.flatMap((t, i) => (t.to === 'new' ? [{ id: `new:${i}`, name: t.name, type: t.type }] : []))]
    .filter((f) => !['multi', 'link', 'bool', 'long', 'secret'].includes(f.type));
  const twinBy = keys.some((f) => f.id === dedupe) ? dedupe : null;

  const upload = useSend((f: File) => {
    const form = new FormData();
    form.append('file', f);
    return api.post<Uploaded>(`/bases/${base.id}/import`, form);
  }, {
    onDone: (r) => {
      setFile(r);
      // Ни одна колонка не подошла: это новая таблица. Первая колонка станет названием строки, для остальных предложим новые поля.
      const fresh = base.manages && r.columns.every((c) => !c.fieldId);
      const only = fresh && writable.length === 1 && writable[0].type === 'text' ? writable[0].id : 'new';
      setTargets(r.columns.map((c, i) => ({ to: c.fieldId ?? (fresh ? (i ? 'new' : only) : null), type: c.type, name: c.name })));
      setChecked(null);
    },
  });
  const body = () => ({
    columns: targets.flatMap((t, index) => (t.to === null ? [] : [t.to === 'new' ? { index, create: { name: t.name, type: t.type } } : { index, fieldId: t.to }])),
    mode, dedupe: mode === 'create' ? null : twinBy, silent, tz: timeZone,
  });
  const check = useSend(() => api.post<Checked>(`/imports/${file!.id}/check`, body()), { onDone: setChecked });
  const run = useSend(() => api.post(`/imports/${file!.id}/run`, body()), { onDone: () => setRunning(true) });
  const state = useGet<State>(running ? `/imports/${file!.id}` : null, { refetchInterval: (q) => (q.state.data?.status === 'done' || q.state.data?.status === 'failed' ? false : 500), staleTime: 0 }).data;
  const finished = state?.status === 'done' || state?.status === 'failed';
  const close = () => {
    void refresh(`/bases/${base.id}`, '/directory');
    onClose();
  };
  const set = (i: number, patch: Partial<Target>) => {
    setTargets(targets.map((t, k) => (k === i ? { ...t, ...patch } : t)));
    setChecked(null);
  };
  const mapped = targets.filter((t) => t.to !== null).length;
  const problem = (check.error ?? run.error) as ApiFail | null;

  return (
    <Dialog open wide onOpenChange={close} title={tr('Загрузка из файла')} about={file ? `${file.name}: ${count(file.total, ROWS)}` : undefined}>
      {!file && (
        <>
          <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) upload.mutate(f); }}>
            <Upload size={22} />
            <b>{upload.isPending ? tr('Читаем файл…') : tr('Выберите файл или перетащите его сюда')}</b>
            <span className="hint">{tr('Excel (xlsx) или CSV до 25 МБ. Первая строка: названия колонок.')}</span>
            <input type="file" accept=".xlsx,.csv,.tsv,.txt" disabled={upload.isPending} aria-label={tr('Файл с таблицей')} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
          </label>
          {upload.error && <p className="form-error" role="alert">{upload.error.message}</p>}
        </>
      )}

      {file && !running && (
        <>
          <div className="mapping" role="table" aria-label={tr('Куда перенести колонки')}>
            <div className="mapping-row mapping-head" role="row"><span role="columnheader">{tr('Колонка в файле')}</span><span role="columnheader">{tr('Поле в базе')}</span></div>
            {file.columns.map((c, i) => {
              const t = targets[i];
              const options = [
                { value: '-', label: tr('Не переносить') },
                ...(base.manages ? [{ value: 'new', label: tr('Создать новое поле') }] : []),
                ...writable.filter((f) => f.id === t.to || !targets.some((x) => x.to === f.id)).map((f) => ({ value: f.id, label: f.name })),
              ];
              return (
                <div key={c.index} className="mapping-row" role="row">
                  <span role="cell"><b>{c.name}</b><small>{c.samples.join(' · ') || tr('пусто')}</small></span>
                  <span role="cell" className="mapping-to">
                    <Picker label={tr('Поле для колонки {name}', { name: c.name })} value={[t.to ?? '-']} options={options} onChange={([v]) => set(i, { to: !v || v === '-' ? null : v })} />
                    {t.to === 'new' && (
                      <span className="mapping-new">
                        <input className="input" aria-label={tr('Название нового поля')} value={t.name} onChange={(e) => set(i, { name: e.target.value })} />
                        <Select label={tr('Тип нового поля')} value={t.type} options={NEW_TYPES.map((x) => ({ value: x, label: FIELD_TYPES[x] }))} onChange={(type) => set(i, { type })} />
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="input-field">
            <span>{tr('Если такая строка уже есть')}</span>
            <Radios
              label={tr('Если такая строка уже есть')}
              value={mode}
              onChange={(m) => { setMode(m); setChecked(null); if (!twinBy) setDedupe(keys[0]?.id ?? null); }}
              options={[
                { value: 'create', label: tr('Создать ещё одну'), hint: tr('Дубли не ищем') },
                { value: 'skip', label: tr('Пропустить строку файла') },
                ...(base.grant.edit !== 'none' ? [{ value: 'update' as const, label: tr('Обновить строку в базе'), hint: tr('Пустые ячейки файла ничего не сотрут') }] : []),
              ]}
              extra={Object.fromEntries((['skip', 'update'] as const).map((m) => [m, (
                <div key={m} className="input-field"><span>{tr('Искать совпадение по полю')}</span>
                  <Picker label={tr('Поле для поиска дублей')} value={twinBy ? [twinBy] : []} options={keys.map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => { setDedupe(v ?? null); setChecked(null); }} />
                </div>
              )]))}
            />
          </div>
          <Toggle on={silent} onChange={setSilent}>{tr('Не запускать процессы по этим строкам')}</Toggle>
          {problem && <p className="form-error" role="alert">{problem.message}</p>}
          {checked && (
            <div ref={result} className="checked" role="status">
              <p>{tr('Создастся:')} <b>{checked.create.toLocaleString(locale())}</b></p>
              <p>{tr('Обновится:')} <b>{checked.update.toLocaleString(locale())}</b></p>
              <p>{tr('Пропустим:')} <b>{checked.skip.toLocaleString(locale())}</b></p>
              <p>{tr('С ошибками:')} <b>{checked.errorCount.toLocaleString(locale())}</b></p>
            </div>
          )}
          {checked && <Twins list={checked.twins} total={checked.skip + checked.update} />}
          {checked && <Problems before list={checked.errors} total={checked.errorCount} />}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setFile(null)}>{tr('Другой файл')}</button>
            {checked && checked.create + checked.update > 0 ? (
              <button type="button" className="btn primary" disabled={run.isPending} onClick={() => run.mutate()}>{tr('Перенести {n} {n|строку|строки|строк}', { n: checked.create + checked.update })}</button>
            ) : (
              <button type="button" className="btn primary" disabled={!mapped || check.isPending || (mode !== 'create' && !twinBy)} onClick={() => check.mutate()}>{check.isPending ? tr('Проверяем…') : tr('Проверить')}</button>
            )}
          </div>
        </>
      )}

      {running && !finished && (
        <div className="progress-box" role="status">
          <p>{tr('Переносим строки: {done} из {total}', { done: (state?.done ?? 0), total: file!.total })}</p>
          <progress max={file!.total} value={state?.done ?? 0} />
          <p className="hint">{tr('Окно можно закрыть, перенос продолжится.')}</p>
        </div>
      )}
      {finished && (
        <>
          {state.error && <p className="form-error" role="alert">{state.error}</p>}
          {state.report && <p>{rich('Готово. Создано: <b>{created}</b>, обновлено: <b>{updated}</b>, пропущено: <b>{skipped}</b>.', { b: (text) => <b>{text}</b> }, { created: state.report.created, updated: state.report.updated, skipped: state.report.skipped })}</p>}
          {state.report?.twins && <Twins list={state.report.twins} total={state.report.skipped + state.report.updated} />}
          {state.report && <Problems list={state.report.errors} total={state.report.errorCount} />}
          <div className="dialog-actions"><button type="button" className="btn primary" onClick={close}>{tr('Закрыть')}</button></div>
        </>
      )}
    </Dialog>
  );
}
