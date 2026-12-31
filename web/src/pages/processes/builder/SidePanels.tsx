import { Check, CircleCheck, CircleX, Eye, History, Play, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'wouter';
import type { AccessRow, VersionItem } from '@crm/shared/builder';
import { ExprError } from '@crm/shared/expr';
import { answered, unansweredText } from '@crm/shared/choose';
import { fieldStates, parseValue, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { plural } from '@crm/shared/plural';
import type { CalculatorStep, ProcessDef, Step } from '@crm/shared/process';
import type { Live } from '@crm/shared/runtime';
import { allSteps, locate } from '@crm/shared/tree';
import { api, useGet } from '../../../app/api';
import { useCan, useDirectory } from '../../../app/session';
import { FieldsForm } from '../../../ui/fields';
import { PickFrom, useTrial } from '../../../ui/picks';
import { SlotsFrom } from '../../../ui/slot';
import { Empty, IconButton, Loading, Parts, Select } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { CalculatorResults } from '../../calculators/calc';
import { StartDialog } from '../../tasks/StartDialog';
import { AccessDialog } from '../Access';
import { KIND_NAME } from '../model/catalog';
import { useRates } from '../model/context';
import { asks, calculatorData, calculatorOf, choices, defaults, filled, fromRows, isAuto, withRows, type RunWorld } from '../model/run';
import { branchText, joinParts, sentence, spanText, startParts, valueText, whoPart } from '../model/text';
import { useStore } from '../store';
import { isRemote, runRemote } from './code/remote';
import { useCtx } from './context';
import { useTeamOptions } from './fields';
import { useRunRows } from './run-rows';

/** Опубликованный процесс, который никто не может запустить, выглядит сломанным: говорим об этом здесь же. */
function WhoStarts() {
  const item = useStore((s) => s.item)!;
  const start = useStore((s) => s.doc!.def.start.kind);
  const [open, setOpen] = useState(false);
  const rows = useGet<AccessRow[]>(`/processes/${item.id}/access`).data;
  // Открытое окно доступа не закрываем посреди работы, даже если первой роли процесс уже открыли.
  if (!open && (start !== 'button' || !rows || rows.some((r) => !r.admin && (r.own ?? r.inherited).start))) return null;
  return (
    <div className="all-good" data-note>
      <TriangleAlert size={22} />
      <p>
        <b>{tr('Запускать может только администратор')}</b>
        {tr('Откройте процесс ролям, которые будут с ним работать.')} <button type="button" className="link" onClick={() => setOpen(true)}>{tr('Настроить доступ')}</button>
      </p>
      <AccessDialog object="process" id={item.id} name={item.name} open={open} onOpenChange={setOpen} />
    </div>
  );
}

export function CheckPanel() {
  const { ctx, issues } = useCtx();
  const { select, setSide } = useStore.getState();
  const item = useStore((s) => s.item)!;
  const live = useStore((s) => s.item!.published !== null && s.doc === s.stored && !s.item!.changed);
  const [starting, setStarting] = useState(false);
  const wrong = issues.filter((i) => !i.warn);
  return (
    <div className="side-body">
      <header className="side-head">
        <h2>{tr('Проверка')}</h2>
        <div className="side-actions">
          <IconButton data-shut label={tr('Закрыть проверку')} onClick={() => setSide('settings')}><X size={16} /></IconButton>
        </div>
      </header>
      {wrong.length === 0 && (
        <div className="all-good">
          <CircleCheck size={22} />
          {live ? <p><b>{tr('Процесс работает')}</b>{tr('Опубликована версия {n}, новые заявки идут по ней.', { n: item.published! })}</p>
            : <p><b>{tr('Ошибок нет')}</b>{tr('Процесс можно публиковать.')}</p>}
        </div>
      )}
      {live && item.grant.start && !item.isBlock && ctx.def.start.kind === 'button' && <button type="button" className="btn fit" onClick={() => setStarting(true)}><Play size={14} /> {tr('Запустить')}</button>}
      {wrong.length === 0 && !item.isBlock && <WhoStarts />}
      {starting && <StartDialog processId={item.id} open onOpenChange={setStarting} />}
      {issues.length > 0 && (
        <>
          <p className="hint">{tr('Нажмите на замечание, чтобы перейти к шагу.')}</p>
          <ul className="issues">
            {issues.map((i, n) => {
              const step = locate(ctx.def.steps, i.stepId)?.step;
              return (
                <li key={n}>
                  <button type="button" onClick={() => select(i.stepId, true)}>
                    <TriangleAlert size={16} />
                    <span>
                      <b>{i.text}</b>
                      <small>{i.warn ? `${tr('Публиковать можно, но проверьте.')} ` : ''}{step ? `${KIND_NAME[step.kind]}: ${joinParts(sentence(step, ctx))}` : tr('Старт')}</small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export function useRunWorld(): RunWorld {
  const { ctx } = useCtx();
  const env = useRates();
  return useMemo(() => ({ def: ctx.def, values: ctx.values, env, show: (field, value, near) => valueText(ctx, field, value, near), calculator: ctx.world.calculator, accountCurrency: ctx.world.accountCurrency, row: () => undefined }), [ctx, env]);
}

/** Пока сотрудник заполняет калькулятор, он сразу видит расчёт. */
function RunCalculator({ step, world, values }: { step: CalculatorStep; world: RunWorld; values: RowData }) {
  const def = calculatorOf(world, step);
  const data = useMemo(() => {
    try {
      return def ? calculatorData(world, values, step, def) : {};
    } catch (e) {
      // Недописанное число: расчёт появится, когда его допишут.
      if (e instanceof ExprError) return {};
      throw e;
    }
  }, [world, values, step, def]);
  if (!def) return <p className="hint">{tr('Калькулятор загружается или вам не открыт')}</p>;
  return <CalculatorResults def={def} data={data} id={step.calculatorId!} version={step.version} />;
}

/** Почему ветку в пробном запуске выбирает человек. */
const choiceHint = (step: Step): string =>
  step.kind === 'tool' || step.kind === 'ai' ? tr('В пробном запуске наружу ничего не уходит. Что проверить?')
    : step.kind === 'paper' ? tr('Клиенту в пробном запуске ничего не уходит. Что проверить: он согласен или нет?')
    : step.kind === 'answer' ? tr('Настоящего сервиса здесь нет. Что проверить: ответ пришёл или его не дождались?')
    : step.kind === 'wait' ? tr('В пробном запуске ждать некого. Что проверить: строка изменилась вовремя или нет?')
    : step.kind === 'message' || step.kind === 'mail' ? tr('В пробном запуске наружу ничего не уходит. Что проверить: дошло или не вышло?')
    : step.kind === 'record' ? tr('Строка в пробном запуске не меняется. Какую ветку проверить?')
      : step.kind === 'condition' && step.branches.some((b) => b.share) ? tr('Кто попадёт в долю, решает жребий настоящей заявки. Какую ветку проверить?')
        : tr('Данных для условия нет. Какую ветку проверить?');

export function RunPanel() {
  const { ctx } = useCtx();
  const run = useStore((s) => s.run)!;
  const [values, setValues] = useState<RowData>({});
  const { world, loading } = useRunRows(useRunWorld(), useMemo(() => ({ ...run.values, ...values }), [run.values, values]));
  const { beginRun, stepRun, endRun } = useStore.getState();
  const step = run.current && run.current !== 'start' ? (locate(ctx.def.steps, run.current)?.step ?? null) : null;
  const auto = step ? isAuto(world, step, run.values) : false;
  const mayCode = useCan('code');
  const near = useMemo(() => withRows(world, { ...run.values, ...values }), [world, run.values, values]);
  const fields = useMemo(() => (run.current && !auto ? asks(world, run.current, near) : []), [world, run.current, near, auto]);
  /** Что процесс возьмёт из строки, выбранной прямо сейчас. */
  const taken = useMemo(() => { const old = new Set(fromRows(world, run.values).map((v) => v.ref)); return run.current && !loading ? fromRows(world, near).filter((v) => !old.has(v.ref)) : []; }, [world, run.current, run.values, near, loading]);
  const branches = step ? choices(step, run.values, world) : [];
  const place = useTrial(world.values, near, world.env);
  const turn = `${run.current}:${run.log.length}`;
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setValues(defaults(world, run));
    setErrors({});
  }, [turn]);
  useEffect(() => {
    if (!auto || !step) return;
    let stale = false;
    const timer = setTimeout(() => {
      if (!isRemote(world, step)) return stepRun(world);
      void runRemote(world, step, run.values, mayCode).then(
        (choice) => !stale && stepRun(world, choice),
        (e: Error) => !stale && stepRun(world, { code: { skipped: tr('Код не выполнился: {error}', { error: e.message }) } }),
      );
    }, 750);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // Шаг и значения меняются только вместе с turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, turn, stepRun, world, mayCode]);
  const [waiting, setWaiting] = useState(false);

  const next = (choice: { reject?: boolean; branch?: string } = {}) => {
    const wrong: Record<string, string> = {};
    const ready: RowData = {};
    for (const f of fields) {
      if (f.type === 'file') {
        ready[f.id] = values[f.id] ? [tr('пример')] : null;
        continue;
      }
      const r = parseValue(f, values[f.id], near);
      if (!r.ok) wrong[f.id] = r.error;
      // Пустое поле тоже ответ: условие знает, что значения нет.
      ready[f.id] = r.ok ? (r.value ?? null) : null;
    }
    const states = fieldStates(fields, ready);
    for (const id of states.hidden) delete wrong[id];
    // Отказ и «не ответили» формы не требуют.
    const light = choice.reject || (choice.branch !== undefined && choice.branch !== branches[0]?.id);
    if (!light) for (const f of fields) if (states.required.has(f.id) && !answered(f, ready[f.id])) wrong[f.id] ??= f.type === 'file' ? tr('Приложите файл') : unansweredText(f, ready[f.id]);
    setErrors(wrong);
    if (Object.keys(wrong).length) return;
    if (!step || !isRemote(world, step)) return stepRun(world, { ...choice, values: ready });
    setWaiting(true);
    runRemote(world, step, withRows(world, { ...run.values, ...ready }), mayCode)
      .then((done) => stepRun(world, { ...done, values: ready }), (e: Error) => say(e.message))
      .finally(() => setWaiting(false));
  };
  // Файл в пробном запуске не загружаем: достаточно отметки, что его приложили.
  const shown = fields.map((f) => (f.type === 'file' ? { ...f, type: 'bool' as const, hint: tr('Файл приложен') } : f));

  return (
    <div className="side-body">
      <header className="side-head">
        <h2>{tr('Пробный запуск')}</h2>
        <div className="side-actions">
          <IconButton label={tr('Начать сначала')} onClick={() => beginRun(world)}><RotateCcw size={15} /></IconButton>
          <IconButton data-shut label={tr('Закончить пробный запуск')} onClick={endRun}><X size={16} /></IconButton>
        </div>
      </header>
      <p className="hint">{tr('Настоящие данные не меняются. Пройдите процесс за каждую роль по очереди.')}</p>

      <div className="run-now" aria-live="polite">
        {run.result && (
          <div className="all-good" data-bad={run.failed}>
            {run.failed ? <CircleX size={22} /> : <CircleCheck size={22} />}
            <p><b>{run.failed ? tr('Заявка закрыта') : tr('Готово')}</b>{run.result}</p>
          </div>
        )}
        {run.current && (
          <>
            <p className="run-step"><Parts parts={!step ? startParts(ctx) : step.kind === 'task' || step.kind === 'approval' || step.kind === 'calculator' ? [whoPart(ctx, step.who), { text: ` ${filled(world, run.values, step.action)}` }] : sentence(step, ctx)} /></p>
            {auto && <p className="hint">{tr('Система делает это сама…')}</p>}
            {fields.length > 0 && step?.kind !== 'task' && step?.kind !== 'approval' && step?.kind !== 'calculator' && run.current !== 'start' && <p className="hint">{tr('В пробном запуске результат не известен. Впишите, что должно получиться:')}</p>}
            {fields.length > 0 && step?.kind !== 'condition' && <SlotsFrom value=""><PickFrom value={place}><FieldsForm fields={shown} values={{ ...run.values, ...values }} errors={errors} onChange={setValues} /></PickFrom></SlotsFrom>}
            {taken.length > 0 && <p className="hint">{tr('Из выбранной строки: {list}', { list: taken.map((v) => `${v.field.name}: ${valueText(ctx, v.field, near[v.ref], near)}`).join(', ') })}</p>}
            {step?.kind === 'calculator' && <RunCalculator step={step} world={world} values={near} />}
            {step?.kind === 'approval' ? (
              <div className="row">
                <button type="button" className="btn primary" disabled={loading} onClick={() => next()}>{tr('Подтвердить⟨решение⟩')}</button>
                <button type="button" className="btn" onClick={() => next({ reject: true })}>{tr('Отказать')}</button>
              </div>
            ) : step && branches.length > 0 ? (
              <>
                <p className="hint">{choiceHint(step)}</p>
                <div className="chips">
                  {branches.map((b) => <button key={b.id} type="button" className="chip" onClick={() => (step.kind === 'condition' ? stepRun(world, { branch: b.id }) : next({ branch: b.id }))}>{branchText(b, ctx)}</button>)}
                </div>
              </>
            ) : !auto && (
              <button type="button" className="btn primary wide" disabled={waiting || loading} onClick={() => next()}>{run.current === 'start' ? tr('Запустить') : tr('Готово')}</button>
            )}
          </>
        )}
      </div>

      {run.log.length > 0 && (
        <section className="field">
          <h3>{tr('Что уже произошло')}</h3>
          <ol className="log">
            {run.log.map((l, i) => {
              const s = locate(ctx.def.steps, l.id)?.step;
              return (
                <li key={i}>
                  <Check size={14} strokeWidth={2.6} />
                  <span>{s && <Parts parts={sentence(s, ctx)} />}{l.note && <small>{l.note}</small>}{l.output && <pre className="code-out" aria-label={tr('Вывод кода')}>{l.output.join('\n')}</pre>}</span>
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {run.result && <button type="button" className="btn wide" onClick={() => beginRun(world)}>{tr('Пройти ещё раз')}</button>}
    </div>
  );
}

export function useLive(enabled: boolean) {
  const id = useStore((s) => s.item?.id);
  const team = useStore((s) => s.team);
  return useGet<Live>(enabled && id ? `/processes/${id}/live?team=${team}` : null, { refetchInterval: 20_000 });
}

const minutesSince = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));

export function LivePanel() {
  const d = useDirectory();
  const { ctx } = useCtx();
  const teams = useTeamOptions();
  const team = useStore((s) => s.team);
  const selected = useStore((s) => s.selected);
  const published = useStore((s) => s.item?.published ?? null);
  const { setTeam, select } = useStore.getState();
  const live = useLive(true);
  const head = <header className="side-head"><h2>{tr('Контроль')}</h2></header>;
  if (published === null || live.error?.status === 404) {
    return <div className="side-body">{head}<Empty title={tr('Заявок ещё не было')} text={published === null ? tr('Опубликуйте процесс и запустите его. Здесь появится, на каком шаге стоит каждая заявка.') : tr('Как только процесс запустят, здесь будет видно, на каком шаге стоит каждая заявка.')} /></div>;
  }
  if (live.error) return <div className="side-body">{head}<p className="hint">{live.error.message}</p></div>;
  if (!live.data) return <div className="side-body">{head}<Loading /></div>;

  const { total, late, failed, steps } = live.data;
  const all = allSteps(ctx.def.steps);
  const list = all.filter((s) => steps[s.id]);
  // Шаг, на котором заявок нет, тоже отвечает на нажатие: словами, что здесь пусто.
  const current = all.find((s) => s.id === selected);
  const here = current && (steps[current.id] ?? { items: [], avgMinutes: null });
  return (
    <div className="side-body">
      {head}
      <Select label={tr('Команда')} value={team} options={[{ value: 'all', label: tr('Все команды') }, ...teams]} onChange={setTeam} />
      <div className="totals">
        <p><b>{total}</b>{tr('{total|заявка|заявки|заявок} в работе', { total })}</p>
        <p data-late={late > 0 || undefined}><b>{late}</b>{plural(late, ['просрочена', 'просрочены', 'просрочено'])}</p>
      </div>
      {failed > 0 && <p className="notice"><TriangleAlert size={15} /> {tr('{failed} {failed|заявка остановлена|заявки остановлены|заявок остановлено} ошибкой. Откройте заявку, чтобы увидеть причину', { failed })}</p>}
      {current && here ? (
        <section className="field">
          <h3><Parts parts={sentence(current, ctx)} /></h3>
          {here.avgMinutes !== null && <p className="hint">{tr('Обычно занимает {avgMinutes}', { avgMinutes: spanText(here.avgMinutes) })}</p>}
          {here.items.length === 0 && <p className="hint">{tr('Сейчас на этом шаге нет заявок.')}</p>}
          <ul className="people">
            {here.items.map((x) => (
              <li key={`${x.requestId}${x.since}`} data-late={x.late || undefined}>
                <Link href={`/requests/${x.requestId}`}>
                  <span><b>{x.person}</b><small>{tr('№ {no},', { no: x.no })} {x.title || tr('без названия')}{x.teamId ? `. ${d.team(x.teamId)?.name ?? ''}` : ''}</small></span>
                  <span className="people-time">{spanText(minutesSince(x.since))}{x.late && <small>{tr('просрочено')}</small>}</span>
                </Link>
              </li>
            ))}
          </ul>
          <button type="button" className="link" onClick={() => select(null)}>{tr('Показать все шаги')}</button>
        </section>
      ) : list.length ? (
        <section className="field">
          <h3>{tr('По шагам')}</h3>
          <ul className="people">
            {list.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => select(s.id, true)}>
                  <span><Parts parts={sentence(s, ctx)} /></span>
                  <span className="card-live">
                    {steps[s.id].late > 0 && <b className="late">{steps[s.id].late}</b>}
                    <b>{steps[s.id].count}</b>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : <p className="hint">{tr('Сейчас заявок нет.')}</p>}
    </div>
  );
}

export function VersionsPanel() {
  const d = useDirectory();
  const item = useStore((s) => s.item)!;
  const viewing = useStore((s) => s.viewing);
  const changed = useStore((s) => s.doc !== s.stored || !!s.item?.changed);
  const { setSide, view, restore } = useStore.getState();
  const list = useGet<VersionItem[]>(`/processes/${item.id}/versions`);
  const open = async (version: number) => {
    try {
      const v = await api.get<{ version: number; def: ProcessDef }>(`/processes/${item.id}/versions/${version}`);
      view(v);
    } catch (e) {
      say((e as Error).message);
    }
  };
  return (
    <div className="side-body">
      <header className="side-head">
        <History size={17} />
        <h2>{tr('Версии')}</h2>
        <div className="side-actions">
          <IconButton data-shut label={tr('Закрыть версии')} onClick={() => setSide('settings')}><X size={16} /></IconButton>
        </div>
      </header>
      <p className="hint">{tr('Каждая публикация сохраняется. Начатые заявки идут по той версии, с которой начались.')}</p>
      {!list.data ? <Loading /> : !list.data.length ? <p className="hint">{tr('Процесс ещё не публиковали.')}</p> : (
        <ul className="versions">
          {list.data.map((v) => (
            <li key={v.version} data-on={viewing?.version === v.version || undefined}>
              <span>
                <b>{tr('Версия {version}', { version: v.version })}</b>{v.current && <span className="status" data-on>{tr('Работает')}</span>}
                <small>{new Date(v.publishedAt).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}{v.publishedBy ? `, ${d.user(v.publishedBy)?.name ?? tr('удалённый сотрудник')}` : ''}</small>
              </span>
              <IconButton label={viewing?.version === v.version ? tr('Вернуться к черновику') : tr('Посмотреть на схеме')} side="left" onClick={() => (viewing?.version === v.version ? view(null) : void open(v.version))}>{viewing?.version === v.version ? <X size={15} /> : <Eye size={15} />}</IconButton>
              {(!v.current || changed) && <button type="button" className="btn small" onClick={() => void restore(v.version)}>{tr('Вернуть в черновик')}</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
