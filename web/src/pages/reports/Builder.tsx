// Конструктор отчёта: слева настоящие данные, справа настройки.
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { cleanFilter } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { emptyReport, reportProblem, type ReportCard, type ReportConfig, type SourceInfo } from '@crm/shared/report';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useCan, useDirectory } from '../../app/session';
import { Empty, Loading, PageHead } from '../../ui/kit';
import { DeskHint } from '../../ui/sheet';
import { say } from '../../ui/toast';
import { draftPlace, readySamples, useReport } from './data';
import { Drill } from './Drill';
import { Editor, fit, useSource } from './Editor';
import { periodText, ReportBody, type Pick } from './Result';

/** Условия во время ввода хранят числа строкой: на сервер уходит приведённое. */
export const clean = (c: ReportConfig, info: SourceInfo | undefined): ReportConfig =>
  !info ? c : { ...c, filter: cleanFilter(c.filter, info.fields), measures: c.measures.map((m) => (m.filter ? { ...m, filter: cleanFilter(m.filter, info.fields) } : m)) };

/** Живой предпросмотр: считает, когда человек остановился и настройки полные. */
export function Preview({ config, info, small }: { config: ReportConfig; info: SourceInfo | undefined; small?: boolean }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const ready = useMemo(() => clean(config, info), [config, info]);
  const problem = info ? reportProblem(ready, ready.view === 'funnel' ? [...info.fields, ...info.stages.map((s) => ({ id: s.field, name: s.name, type: 'list' as const }))] : info.fields) : null;
  const text = JSON.stringify(ready);
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    if (!info || problem) return;
    const timer = setTimeout(() => setLate(text), 350);
    return () => clearTimeout(timer);
  }, [text, info, problem]);
  const place = useMemo(() => (late ? draftPlace(JSON.parse(late) as ReportConfig) : null), [late]);
  const q = useReport(place);
  if (problem) return <Empty title={tr('Осталось настроить')} text={problem} />;
  if (!info || !place) return <Loading />;
  return (
    <>
      {q.data && !small && <p className="hint">{periodText(q.data)}</p>}
      <ReportBody q={q} onPick={setPick} small={small} />
      {pick && <Drill place={place} pick={pick} onClose={() => setPick(null)} />}
    </>
  );
}

function Constructor({ card, start }: { card: ReportCard | null; start: { name: string; about: string; config: ReportConfig } }) {
  const [, go] = useLocation();
  const [name, setName] = useState(start.name);
  const [about, setAbout] = useState(start.about);
  const [config, setConfig] = useState(start.config);
  const info = useSource(config);
  const [seen, setSeen] = useState(info.data);
  // Сменили источник: из прежних настроек остаётся то, что к нему подходит.
  if (info.data && info.data !== seen) {
    setSeen(info.data);
    if (seen && (seen.source !== info.data.source || seen.of !== info.data.of)) setConfig(fit(config, info.data));
  }
  const dirty = JSON.stringify([name, about, config]) !== JSON.stringify([start.name, start.about, start.config]);
  const saved = useUnsaved(dirty);
  const save = useSend(async () => {
    const body = { name, about, config: clean(config, info.data) };
    if (!card) return (await api.post<{ id: string }>('/reports', body)).id;
    await api.patch(`/reports/${card.id}`, { ...body, version: card.version });
    return card.id;
  }, { refresh: ['/reports', '/data'], onDone: (id) => { say(tr('Отчёт сохранён')); saved(); go(card ? `/reports/${id}` : `/reports/${id}?new=1`); } });
  return (
    <div className="page vw rp-builder">
      <PageHead title={card ? tr('Настройка отчёта') : tr('Новый отчёт')}
        actions={(
          <>
            <Link href={card ? `/reports/${card.id}` : '/reports'} className="btn">{tr('Отмена')}</Link>
            <button type="button" className="btn primary" disabled={!name.trim() || save.isPending || (!!card && !dirty)} onClick={() => save.mutate()}>{tr('Сохранить')}</button>
          </>
        )} />
      <DeskHint />
      <div className="rp-columns">
        <section className="rp-stage-area" aria-label={tr('Предпросмотр')}>
          <div className="rp-names">
            <input className="input" aria-label={tr('Название отчёта')} placeholder={tr('Название отчёта')} value={name} onChange={(e) => setName(e.target.value)} autoFocus={!card} />
            <input className="input" aria-label={tr('Пояснение')} placeholder={tr('Пояснение, если нужно')} value={about} onChange={(e) => setAbout(e.target.value)} />
          </div>
          {info.error ? <Empty title={tr('Источник недоступен')} text={info.error.message} /> : <Preview config={config} info={info.data} />}
        </section>
        <aside aria-label={tr('Настройки')}><Editor config={config} info={info.error ? undefined : info.data} onChange={setConfig} /></aside>
      </div>
    </div>
  );
}

export function Builder({ id }: { id: string | null }) {
  const may = useCan('reports');
  const d = useDirectory();
  const sample = new URLSearchParams(useSearch()).get('sample');
  const { data, error } = useGet<ReportCard>(id ? `/reports/${id}` : null, { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false });
  if (!may) return <Empty title={tr('Собирать отчёты вам не разрешено')} text={tr('Попросите администратора дать роли право «Создавать отчёты».')} />;
  if (error) return <Empty title={tr('Отчёт недоступен')} text={error.message} />;
  if (id && !data) return <Loading />;
  const ready = readySamples(d).find((s) => s.id === sample);
  return <Constructor card={data ?? null} start={data ? { name: data.name, about: data.about, config: data.config! } : ready ? { name: ready.name, about: ready.about, config: ready.config } : { name: '', about: '', config: emptyReport() }} />;
}
