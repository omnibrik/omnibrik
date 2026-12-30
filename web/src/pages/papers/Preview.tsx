// Настоящий PDF рядом с настройками. Его собирает сервер из ещё не сохранённого шаблона.
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { lang, tr } from '@crm/shared/i18n';
import { pageSize, type PaperDef } from '@crm/shared/papers';
import { useGet } from '../../app/api';
import { IconButton, Picker } from '../../ui/kit';
import { useSetup } from './blocks';

interface Look {
  url: string;
  pages: number;
  /** Знаки, которых нет в шрифте: на их месте в PDF пусто. */
  lost: string;
}
type At = { rowId: string } | { requestId: string } | null;

/** PDF приходит не в JSON, поэтому общий api.post не подходит. */
async function draw(def: PaperDef, at: At, signal: AbortSignal): Promise<Look> {
  const r = await fetch('/api/papers/preview', { method: 'POST', signal, headers: { 'x-crm': '1', 'x-lang': lang(), 'content-type': 'application/json' }, body: JSON.stringify({ def, ...at }) });
  if (!r.ok) {
    const e = (await r.json().catch(() => null))?.error;
    throw new Error(e?.message ?? tr('Документ не собрался. Попробуйте ещё раз'));
  }
  return { url: URL.createObjectURL(await r.blob()), pages: Number(r.headers.get('x-paper-pages')) || 1, lost: decodeURIComponent(r.headers.get('x-paper-lost') ?? '') };
}

/** На чём показать: выдуманный пример или своя строка базы, своя заявка. */
function Real({ def, value, onChange }: { def: PaperDef; value: string; onChange: (id: string) => void }) {
  const [text, setText] = useState('');
  const { source } = def;
  const rows = useGet<{ id: string; title: string }[]>(source.kind === 'base' && source.baseId ? `/bases/${source.baseId}/lookup?q=${encodeURIComponent(text)}` : null);
  const requests = useGet<{ items: { id: string; no: number; title: string }[] }>(source.kind === 'process' && source.processId ? `/requests?processId=${source.processId}&limit=50&search=${encodeURIComponent(text)}` : null);
  const known = useRef(new Map<string, string>());
  const list = source.kind === 'base' ? (rows.data ?? []).map((r) => ({ value: r.id, label: r.title || tr('Без названия') })) : (requests.data?.items ?? []).map((r) => ({ value: r.id, label: tr('№ {no}. {title}', { no: r.no, title: r.title }) }));
  for (const x of list) known.current.set(x.value, x.label);
  const options = [{ value: '', label: tr('Пример с выдуманными данными') }, ...(value && !list.some((x) => x.value === value) ? [{ value, label: known.current.get(value) ?? '…' }] : []), ...list];
  return <Picker required label={tr('На чём показать')} value={[value]} options={options} onSearch={setText} loading={rows.isFetching || requests.isFetching} onChange={([id]) => onChange(id ?? '')} />;
}

export function Preview({ def, ready }: { def: PaperDef; ready: boolean }) {
  const setup = useSetup();
  const [real, setReal] = useState('');
  const [look, setLook] = useState<Look | null>(null);
  /** Вид, который уже нарисован. Новый ложится сверху, когда готов: иначе лист мигал бы при каждой правке. */
  const [drawn, setDrawn] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const shown = useRef<string[]>([]);
  const { source } = def;
  const about = source.kind === 'base' ? source.baseId : source.processId;
  const closed = !!def.word && setup?.office === false;
  const empty = def.word ? !def.word.file : !def.blocks.length;
  const text = JSON.stringify(def);
  useEffect(() => setReal(''), [source.kind, about]);
  useEffect(() => {
    if (!ready || closed || empty) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      setBusy(true);
      draw(JSON.parse(text) as PaperDef, real ? (source.kind === 'base' ? { rowId: real } : { requestId: real }) : null, stop.signal).then((next) => {
        shown.current.push(next.url);
        for (const old of shown.current.splice(0, shown.current.length - 2)) URL.revokeObjectURL(old);
        setLook(next);
        setPage((p) => Math.min(p, next.pages));
        setError('');
        setBusy(false);
      }, (e: Error) => {
        if (stop.signal.aborted) return;
        setError(e.message);
        setBusy(false);
      });
    }, 600);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [text, real, ready, closed, empty, source.kind]);
  useEffect(() => () => shown.current.forEach((url) => URL.revokeObjectURL(url)), []);

  const [w, h] = pageSize(def.page);
  const src = look && `${look.url}#toolbar=0&navpanes=0&view=FitH&page=${page}`;
  useEffect(() => {
    // Не каждый браузер сообщает, что PDF открылся.
    const timer = src ? setTimeout(() => setDrawn(src), 1500) : undefined;
    return () => clearTimeout(timer);
  }, [src]);
  return (
    <section className="paper-panel paper-look">
      <header>
        <h2>{tr('Как это выглядит')}</h2>
        {look && !empty && !closed && look.pages > 1 && (
          <span className="paper-pages">
            <IconButton label={tr('Прошлая страница')} disabled={page < 2} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></IconButton>
            {tr('{n} из {all}', { n: page, all: look.pages })}
            <IconButton label={tr('Следующая страница')} disabled={page >= look.pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></IconButton>
          </span>
        )}
        {look && !empty && !closed && <a href={look.url} target="_blank" rel="noreferrer" className="icon-btn" aria-label={tr('Открыть в новой вкладке')} title={tr('Открыть в новой вкладке')}><ExternalLink size={16} /></a>}
      </header>
      {about && !closed && !empty && <Real def={def} value={real} onChange={setReal} />}
      {closed ? <p className="hint">{tr('Показать здесь свой файл Word нельзя: на сервере нет LibreOffice, которая превращает его в PDF. Сохраните шаблон, создайте документ из строки или заявки и откройте его в Word.')}</p>
        : empty ? <p className="hint">{def.word ? tr('Загрузите файл Word, и здесь появится готовый документ') : tr('Добавьте первый блок, и здесь появится готовый документ')}</p> : (
          <>
            {error && <p className="paper-warn" role="alert">{error}</p>}
            {look?.lost && <p className="paper-warn">{tr('Этих знаков нет в шрифте, в PDF на их месте пусто: {list}', { list: look.lost })}</p>}
            <div className="paper-sheet" style={{ aspectRatio: `${w} / ${h}` }} aria-busy={busy || undefined}>
              {[drawn, src].filter((x, i, all) => x && all.indexOf(x) === i).map((x) => <iframe key={x} src={x!} title={tr('Вид документа')} data-wait={x !== drawn || undefined} onLoad={() => setTimeout(() => x === src && setDrawn(x), 250)} />)}
              {!look && !error && <div className="loading"><i className="spinner" />{tr('Собираем документ')}</div>}
            </div>
            {look && <a href={look.url} target="_blank" rel="noreferrer" className="btn paper-open">{tr('Посмотреть документ')}</a>}
          </>
        )}
    </section>
  );
}
