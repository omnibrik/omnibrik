// Конструктор шаблона: слева настройки, справа готовый документ.
import { ArrowDown, ArrowUp, Copy, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { DropdownMenu, Popover } from 'radix-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { isMasked } from '@crm/shared/fields';
import { hushed } from '@crm/shared/sight';
import { LANGS, tr, type Lang } from '@crm/shared/i18n';
import { ourToday } from '@crm/shared/zone';
import { PAPER_SAMPLES, paperSample, type SampleId } from '@crm/shared/paper-samples';
import { BLOCKS, emptyPaper, makeBlock, numberText, PAGE_SIZES, paperIssues, paperReads, type BlockKind, type PaperBlock, type PaperDef, type PaperIssue, type PaperItem, type PaperSource, type WordCheck } from '@crm/shared/papers';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useDirectory } from '../../app/session';
import { ConfirmButton, Empty, Icon, IconButton, IconPicker, Loading, NumberField, PageHead, Picker, Segmented, Select, TextField, Toggle, Chips } from '../../ui/kit';
import { DeskHint } from '../../ui/sheet';
import { say } from '../../ui/toast';
import { uid } from '../processes/model/edit';
import { AlignPick, BlockBody, useBlockText, useSetup } from './blocks';
import { Fold, Row } from './parts';
import { Preview } from './Preview';
import { nameOf, PaperText, SheetContext, useSheet, useValues } from './values';
import { WordPart } from './WordPart';
import { tidy, usePaperWorld } from './world';
import './papers.css';

interface Draft {
  name: string;
  about: string;
  icon: string;
  def: PaperDef;
  version: number;
}
type SetDef = (p: Partial<PaperDef>) => void;
/** Где лежит несохранённый новый шаблон. У каждой заготовки своё место, иначе одна открылась бы вместо другой. */
export const freshBox = (search: string): string => `crm-paper-new${search}`;
const emptyWord = () => ({ file: null, name: '', tags: [], loops: [] });
/** Сервер возвращает описание с другим порядком ключей, для сравнения он не важен. */
const plain = (x: unknown): string => JSON.stringify(x, (_, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

const Problems = ({ list }: { list: PaperIssue[] }) => list.length > 0 && <ul className="paper-problems">{list.map((i) => <li key={i.text} data-soft={i.warn || undefined}><TriangleAlert size={15} /> {i.text}</li>)}</ul>;

export function SourcePick({ source, onChange }: { source: PaperSource; onChange: (s: PaperSource) => void }) {
  const d = useDirectory();
  return (
    <Row label={tr('О чём документ')}>
      <Segmented label={tr('О чём документ')} value={source.kind} options={[{ value: 'base', label: tr('О строке базы') }, { value: 'process', label: tr('О заявке процесса') }]} onChange={(kind) => kind !== source.kind && onChange(kind === 'base' ? { kind, baseId: null } : { kind, processId: null })} />
      {source.kind === 'base'
        ? <Picker required label={tr('База')} placeholder={tr('Выберите базу')} value={source.baseId ? [source.baseId] : []} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={([baseId]) => baseId && baseId !== source.baseId && onChange({ kind: 'base', baseId })} />
        : <Picker required label={tr('Процесс')} placeholder={tr('Выберите процесс')} value={source.processId ? [source.processId] : []} options={d.processes.filter((p) => p.grant.edit || p.id === source.processId).map((p) => ({ value: p.id, label: p.name }))} onChange={([processId]) => processId && processId !== source.processId && onChange({ kind: 'process', processId })} />}
    </Row>
  );
}

function PagePart({ def, set }: { def: PaperDef; set: SetDef }) {
  const { page } = def;
  const put = (p: Partial<PaperDef['page']>) => set({ page: { ...page, ...p } });
  return (
    <>
      <div className="paper-pair">
        <Row label={tr('Размер')}>
          <Select label={tr('Размер листа')} value={page.size} options={[...(Object.keys(PAGE_SIZES) as (keyof typeof PAGE_SIZES)[]).map((v) => ({ value: v, label: v })), { value: 'label' as const, label: tr('Этикетка') }]}
            onChange={(size) => put({ size, margin: size === 'label' ? Math.min(page.margin, 3) : page.size === 'label' ? 18 : page.margin })} />
        </Row>
        {page.size === 'label' ? (
          <Row label={tr('Ширина и высота, мм')}>
            <div className="row"><NumberField label={tr('Ширина этикетки')} min={10} max={500} value={page.width} onChange={(width) => put({ width })} /> × <NumberField label={tr('Высота этикетки')} min={10} max={500} value={page.height} onChange={(height) => put({ height })} /></div>
          </Row>
        ) : (
          <Row label={tr('Положение листа')}><Select label={tr('Положение листа')} value={page.wide ? 'wide' : 'tall'} options={[{ value: 'tall', label: tr('Вертикально') }, { value: 'wide', label: tr('Горизонтально') }]} onChange={(v) => put({ wide: v === 'wide' })} /></Row>
        )}
        <Row label={tr('Поля со всех сторон, мм')}><NumberField label={tr('Поля в миллиметрах')} min={0} max={60} value={page.margin} onChange={(margin) => put({ margin })} /></Row>
        <Row label={tr('Размер букв')}><NumberField label={tr('Размер букв')} min={5} max={24} value={def.size} onChange={(size) => set({ size })} /></Row>
      </div>
      {(['header', 'footer'] as const).map((k) => (
        <Row key={k} label={k === 'header' ? tr('Вверху каждой страницы') : tr('Внизу каждой страницы')}>
          <PaperText pages label={k === 'header' ? tr('Вверху каждой страницы') : tr('Внизу каждой страницы')} placeholder={k === 'header' ? tr('Например, {{Наша компания: Название}}') : tr('Например, Страница {{Номер страницы}} из {{Всего страниц}}')} value={def[k].text} onChange={(text) => set({ [k]: { ...def[k], text } })} />
          {def[k].text && <AlignPick value={def[k].align} onChange={(align) => set({ [k]: { ...def[k], align } })} />}
        </Row>
      ))}
    </>
  );
}

function NumberPart({ def, set, last }: { def: PaperDef; set: SetDef; last: string | null }) {
  const d = useDirectory();
  const n = def.number;
  const put = (p: Partial<NonNullable<PaperDef['number']>>) => n && set({ number: { ...n, ...p } });
  const today = ourToday();
  return (
    <section className="paper-panel">
      <h2>{tr('Номер')}</h2>
      <Toggle on={!!n} onChange={(on) => set({ number: on ? emptyPaper().number : null })}>{tr('Нумеровать документы по порядку')}</Toggle>
      {n && (
        <>
          <div className="paper-pair">
            <Row label={tr('Образец')}><TextField label={tr('Образец номера')} value={n.mask} onChange={(mask) => put({ mask })} /></Row>
            <Row label={tr('Сколько цифр')}><NumberField label={tr('Сколько цифр в номере')} min={1} max={10} value={n.digits} onChange={(digits) => put({ digits })} /></Row>
          </div>
          <p className="hint">{tr('{year} год, {month} месяц, {no} сам номер. Выглядит так: {sample}', { sample: numberText(n, 1, today) })}{last && ` ${tr('Последний выданный: {last}', { last })}`}</p>
          <Toggle on={n.yearly} onChange={(yearly) => put({ yearly })}>{tr('Каждый год начинать с единицы')}</Toggle>
          {((d.companies?.length ?? 0) > 1 || n.byCompany) && <Toggle on={n.byCompany} onChange={(byCompany) => put({ byCompany })}>{tr('Своя нумерация у каждой нашей компании')}</Toggle>}
        </>
      )}
    </section>
  );
}

/** Поля со скрытой частью, которые стоят в шаблоне: с точками или целиком. */
function OpenPart({ def, set }: { def: PaperDef; set: SetDef }) {
  const { world } = useSheet();
  const values = useValues();
  const masked = [...new Map([...paperReads(def, world).fields.values()].filter((x) => (isMasked(x.field) || (hushed(x.field) && x.field.type !== 'secret')) && x.ref.includes('.')).map((x) => [x.ref, x])).values()];
  if (!masked.length) return null;
  return (
    <section className="paper-panel">
      <h2>{tr('Скрытые поля')}</h2>
      <p className="hint">{tr('В документе они выйдут с точками, как в карточке. Отметьте те, что нужны целиком: файл увидит каждый, кому открыта строка или заявка')}</p>
      {masked.map((x) => <Toggle key={x.ref} on={def.open.includes(x.ref)} onChange={(on) => set({ open: on ? [...def.open, x.ref] : def.open.filter((r) => r !== x.ref) })}>{tr('Показать «{name}» целиком', { name: nameOf(x.ref, values) ?? x.field.name })}</Toggle>)}
    </section>
  );
}

function BlocksPart({ def, set, issues }: { def: PaperDef; set: SetDef; issues: PaperIssue[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const describe = useBlockText();
  const { blocks } = def;
  const put = (next: PaperBlock[]) => set({ blocks: next });
  const add = (kind: BlockKind) => {
    const block = makeBlock(kind, uid('b'));
    // Новый блок встаёт под открытым: так удобнее править середину документа.
    const at = blocks.findIndex((b) => b.id === open);
    put(at < 0 ? [...blocks, block] : [...blocks.slice(0, at + 1), block, ...blocks.slice(at + 1)]);
    setOpen(block.id);
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...blocks];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    put(next);
  };
  const twin = (b: PaperBlock, i: number) => {
    const id = uid('b');
    const copy = JSON.parse(JSON.stringify(b)) as PaperBlock;
    copy.id = id;
    if (copy.kind === 'table') copy.rows.id = id;
    put([...blocks.slice(0, i + 1), copy, ...blocks.slice(i + 1)]);
    setOpen(id);
  };
  const remove = (b: PaperBlock) => {
    put(blocks.filter((x) => x.id !== b.id));
    say(tr('Блок «{name}» удалён', { name: describe(b).title }), () => put(blocks));
  };
  return (
    <section className="paper-panel">
      <h2>{tr('Содержание')}</h2>
      {blocks.length > 0 && (
        <ul className="paper-cards">
          {blocks.map((b, i) => {
            const own = issues.filter((x) => x.at === b.id);
            const { title, about } = describe(b);
            return (
              <Fold key={b.id} title={title} about={about} problem={own.find((x) => !x.warn)?.text} warn={own.filter((x) => x.warn).map((x) => x.text).join('. ') || undefined} open={open === b.id} onOpen={() => setOpen(open === b.id ? null : b.id)}
                acts={(
                  <>
                    <IconButton label={tr('Выше')} side="top" disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={15} /></IconButton>
                    <IconButton label={tr('Ниже')} side="top" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></IconButton>
                    <IconButton label={tr('Сделать копию')} side="top" onClick={() => twin(b, i)}><Copy size={15} /></IconButton>
                    <IconButton label={tr('Удалить')} side="top" onClick={() => remove(b)}><Trash2 size={15} /></IconButton>
                  </>
                )}>
                <BlockBody block={b} set={(p) => put(blocks.map((x) => (x.id === b.id ? ({ ...x, ...p } as PaperBlock) : x)))} />
              </Fold>
            );
          })}
        </ul>
      )}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button type="button" className="add"><Plus size={15} /> {tr('Добавить блок')}</button></DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu paper-add" align="start" sideOffset={4} collisionPadding={8}>
            {BLOCKS.map((b) => <DropdownMenu.Item key={b.kind} className="menu-item" onSelect={() => add(b.kind)}><span>{tr(b.name)}<small>{tr(b.hint)}</small></span></DropdownMenu.Item>)}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </section>
  );
}

function Form({ id, start, last }: { id: string | null; start: Draft; last: string | null }) {
  const [, go] = useLocation();
  const [box] = useState(() => (id ? `crm-paper-${id}` : freshBox(location.search)));
  const [draft, setDraft] = useState<Draft>(() => {
    try {
      const kept = JSON.parse(sessionStorage.getItem(box) ?? 'null') as Draft | null;
      if (kept) return kept;
    } catch {
      sessionStorage.removeItem(box);
    }
    return start;
  });
  const { def } = draft;
  const dirty = plain(draft) !== plain(start);
  const [shown, setShown] = useState(false);
  const setup = useSetup();
  const { world, ready } = usePaperWorld(def.source);
  const clean = useMemo(() => tidy(def, world), [def, world]);
  useEffect(() => {
    if (dirty) sessionStorage.setItem(box, JSON.stringify(draft));
    else sessionStorage.removeItem(box);
  }, [box, draft, dirty]);
  useUnsaved(dirty, true);
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const setDef = useCallback((p: Partial<PaperDef>) => setDraft((d) => ({ ...d, def: { ...d.def, ...p } })), []);

  // Метки файла Word читает сервер. Файл и источник те же: прежний ответ в силе.
  const [marks, setMarks] = useState<{ key: string; problems: PaperIssue[] } | null>(null);
  const [reading, setReading] = useState(false);
  const word = def.word?.file ?? null;
  const markKey = (file: string) => `${file} ${JSON.stringify(def.source)}`;
  const latest = useRef(def);
  latest.current = def;
  const check = async (file: string) => {
    setReading(true);
    try {
      const r = await api.post<WordCheck>('/papers/word', { file, def: tidy(latest.current, world) });
      setDef({ word: r.word });
      setMarks({ key: markKey(r.word.file!), problems: r.problems });
    } catch (e) {
      const text = (e as Error).message;
      if (file === word) setMarks({ key: markKey(file), problems: [{ at: 'word', text }] });
      else say(text);
    }
    setReading(false);
  };
  const about = def.source.kind === 'base' ? def.source.baseId : def.source.processId;
  useEffect(() => {
    if (word && about && ready && !reading && marks?.key !== markKey(word)) void check(word);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word, about, ready, reading]);

  const issues = useMemo(() => (ready ? paperIssues(clean, world) : []), [clean, world, ready]);
  const unread = word && marks?.key === markKey(word) ? marks.problems : [];
  const errors = [...issues.filter((i) => !i.warn), ...unread];
  const at = (...keys: string[]) => [...(shown ? errors : []), ...issues.filter((i) => i.warn)].filter((i) => keys.includes(i.at));
  const save = useSend((sent: { raw: PaperDef; def: PaperDef }) => {
    const body = { name: draft.name, about: draft.about, icon: draft.icon, def: sent.def };
    return id ? api.patch<{ id: string; version: number }>(`/papers/${id}`, { ...body, version: draft.version }) : api.post<{ id: string; version: number }>('/papers', body);
  }, {
    refresh: ['/papers'],
    onDone: (r, sent) => {
      sessionStorage.removeItem(box);
      setShown(false);
      setDraft((d) => ({ ...d, name: d.name.trim(), about: d.about.trim(), version: r.version, def: d.def === sent.raw ? sent.def : d.def }));
      say(id ? tr('Шаблон сохранён. Созданные раньше документы остались прежними') : tr('Шаблон сохранён'));
      if (!id) go(`/papers/${r.id}`, { replace: true });
    },
  });
  const stale = !!id && draft.version !== start.version && !save.isPending;
  const submit = () => {
    setShown(true);
    if (!errors.length && draft.name.trim() && !save.isPending && !reading) save.mutate({ raw: def, def: clean });
  };
  // Поле удалили уже после сохранения: об этом говорим сразу, не дожидаясь правки.
  const broken = !!id && !dirty && errors.length > 0;
  useEffect(() => { if (broken) setShown(true); }, [broken]);
  const other = save.error && Object.keys(save.error.fields).length > 0 ? save.error.message : null;

  return (
    <SheetContext value={{ def, world }}>
      <div className="page paper-page">
        <PageHead title={id ? draft.name || tr('Шаблон документа') : tr('Новый шаблон')}
          actions={(
            <>
              {dirty && id && <ConfirmButton title={tr('Отменить правки?')} text={tr('Шаблон вернётся к сохранённому виду.')} confirm={tr('Отменить правки')} onConfirm={() => { setDraft(start); setShown(false); }}>{tr('Отменить правки')}</ConfirmButton>}
              <Link href="/papers" className="btn">{tr('Закрыть')}</Link>
              <button type="button" className="btn primary" disabled={save.isPending || (!dirty && !!id) || stale} onClick={submit}>{save.isPending ? tr('Сохраняем…') : tr('Сохранить')}</button>
            </>
          )} />
        {stale && (
          <p className="paper-alert" role="alert">
            <span>{tr('Пока вы правили, шаблон изменил кто-то другой. Ваши правки не записаны.')}</span>
            <button type="button" className="btn small" onClick={() => setDraft(start)}>{tr('Открыть свежую версию')}</button>
          </p>
        )}
        {shown && (errors.length > 0 || !draft.name.trim() || other) && <p className="paper-alert" role="alert">{errors.length ? tr('Исправьте отмеченное, и шаблон можно будет сохранить. Замечаний: {n}', { n: errors.length }) : !draft.name.trim() ? tr('Напишите название шаблона') : other}</p>}
        <DeskHint />
        <div className="paper-board">
          <div className="paper-column">
            <section className="paper-panel">
              <Row label={tr('Название шаблона')}>
                <div className="row">
                  <Popover.Root>
                    <Popover.Trigger asChild><button type="button" className="paper-pick" aria-label={tr('Выбрать значок')}><Icon name={draft.icon} /></button></Popover.Trigger>
                    <Popover.Portal><Popover.Content className="menu paper-icons" align="start" sideOffset={6} collisionPadding={12}><IconPicker value={draft.icon} onChange={(icon) => set({ icon })} /></Popover.Content></Popover.Portal>
                  </Popover.Root>
                  <TextField label={tr('Название шаблона')} placeholder={tr('Например, Счёт на оплату')} value={draft.name} onChange={(name) => set({ name })} />
                </div>
              </Row>
              <Row label={tr('Пояснение для сотрудников')}><TextField label={tr('Пояснение для сотрудников')} placeholder={tr('Когда нужен этот документ')} value={draft.about} onChange={(text) => set({ about: text })} /></Row>
              <SourcePick source={def.source} onChange={(source) => setDef({ source })} />
              <Problems list={at('source')} />
              <Row label={tr('Как назвать документ')}><PaperText label={tr('Как назвать документ')} placeholder={tr('Например, Счёт № {{Номер документа}}')} value={def.title} onChange={(title) => setDef({ title })} /></Row>
              <div className="paper-pair">
                <Row label={tr('Какие файлы нужны')}><Chips options={[{ value: 'pdf', label: 'PDF' }, { value: 'word', label: 'Word' }]} value={def.formats} onChange={(formats) => setDef({ formats })} /></Row>
                <Row label={tr('Язык дат, чисел и сумм')}><Select label={tr('Язык документа')} value={def.lang} options={(Object.keys(LANGS) as Lang[]).map((l) => ({ value: l, label: LANGS[l].name }))} onChange={(lang) => setDef({ lang })} /></Row>
              </div>
              <Problems list={at('title')} />
            </section>
            <Segmented label={tr('Как собрать документ')} value={def.word ? 'word' : 'blocks'} options={[{ value: 'blocks', label: tr('Собрать из блоков') }, { value: 'word', label: tr('Свой файл Word') }]}
              onChange={(v) => setDef(v === 'word' ? { word: def.word ?? emptyWord(), ...(setup?.office === false ? { formats: ['word'] } : {}) } : { word: null })} />
            {def.word ? <><WordPart def={def} setWord={(w) => setDef({ word: w })} problems={unread} check={check} busy={reading} /><Problems list={at('word').filter((i) => !unread.includes(i))} /></> : (
              <>
                <BlocksPart def={def} set={setDef} issues={issues.filter((i) => i.warn || shown)} />
                <section className="paper-panel"><h2>{tr('Лист')}</h2><PagePart def={def} set={setDef} /><Problems list={at('page', 'header', 'footer')} /></section>
              </>
            )}
            <NumberPart def={def} set={setDef} last={last} />
            <Problems list={at('number')} />
            <OpenPart def={clean} set={setDef} />
          </div>
          <Preview def={clean} ready={ready && !reading} />
        </div>
      </div>
    </SheetContext>
  );
}

const EMPTY: Draft = { name: '', about: '', icon: 'file-text', version: 0, def: emptyPaper() };

/** Готовый шаблон подстраивается под базу или процесс, которые выбрали в списке. */
function Fresh() {
  const search = useSearch();
  const q = useMemo(() => new URLSearchParams(search), [search]);
  const source: PaperSource = q.get('process') ? { kind: 'process', processId: q.get('process') } : { kind: 'base', baseId: q.get('base') };
  const { world, ready } = usePaperWorld(source);
  const sample = PAPER_SAMPLES.find((x) => x.id === q.get('sample'));
  const twin = useGet<PaperItem>(q.get('copy') && `/papers/${q.get('copy')}`);
  const start = useMemo((): Draft => {
    if (twin.data) return { ...EMPTY, name: tr('{name}, копия', { name: twin.data.name }), about: twin.data.about, icon: twin.data.icon, def: twin.data.def };
    if (sample) return { ...EMPTY, name: tr(sample.name), about: '', icon: sample.icon, def: paperSample(sample.id as SampleId, source, world) };
    return { ...EMPTY, def: { ...emptyPaper(source), word: q.get('word') ? emptyWord() : null } };
    // Мир меняется при каждом обновлении справочника, а начальный вид нужен один.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, ready, twin.data?.id]);
  return ready && !twin.isLoading ? <Form key={search} id={null} start={start} last={null} /> : <Loading />;
}

export function PaperEdit({ id }: { id: string | null }) {
  const { data, error } = useGet<PaperItem>(id && `/papers/${id}`);
  const start = useMemo((): Draft | null => data ? { name: data.name, about: data.about, icon: data.icon, def: data.def, version: data.version } : null, [data]);
  if (!id) return <Fresh />;
  if (error && !data) return <Empty title={tr('Шаблон недоступен')} text={error.message}><Link href="/papers" className="btn">{tr('Все шаблоны')}</Link></Empty>;
  if (!start || !data) return <Loading />;
  if (data.archived) return <Empty title={tr('Шаблон «{name}» в архиве', { name: data.name })} text={tr('Чтобы изменить его, верните его из архива.')}><Link href="/papers" className="btn">{tr('Все шаблоны')}</Link></Empty>;
  return <Form key={id} id={id} start={start} last={data.last} />;
}
