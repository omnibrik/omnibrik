// Конструктор страницы: блоки с настоящими данными слева, настройки выбранного блока справа.
import { ArrowDown, ArrowUp, GripVertical, Lock, Plus, Trash2, Users, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { cleanFilter } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { WIDTHS, type Block, type BlockWidth, type SectionCard } from '@crm/shared/section';
import type { SourceInfo } from '@crm/shared/report';
import { api, queryClient, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, Field, Icon, IconButton, IconPicker, Loading, Segmented } from '../../ui/kit';
import { DeskHint } from '../../ui/sheet';
import { say } from '../../ui/toast';
import { EXTRA_FIELDS } from '../bases/data';
import { clean } from '../reports/Builder';
import { RolesAccess } from '../reports/RolesAccess';
import { AddToMenu } from './AddToMenu';
import { useSpots } from '../settings/plugins/Spots';
import { blockType, presets } from './blocks';
import { useDragOrder } from './drag';
import { BlockBody, Grid } from './Page';

function useWide(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return wide;
}

export function SectionBuilder({ id }: { id: string }) {
  const { data, error } = useGet<SectionCard>(`/sections/${id}?edit=1`, { staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false });
  if (error) return <Empty title={tr('Раздел не открывается')} text={error.message} />;
  return data ? <Constructor key={data.version} card={data} /> : <Loading />;
}

function Gallery({ onAdd }: { onAdd: (b: Block) => void }) {
  const d = useDirectory();
  return (
    <div className="sb-gallery">
      {presets(d, useSpots()?.panels.some((p) => p.place === 'section')).map((p) => <button key={p.id} type="button" onClick={() => onAdd(p.make())}><p.icon size={18} aria-hidden="true" /><span><b>{p.name}</b><small>{p.about}</small></span></button>)}
    </div>
  );
}

function BlockSettings({ block: b, closed, onChange, onRemove }: { block: Block; closed: boolean; onChange: (b: Block) => void; onRemove: () => void }) {
  const d = useDirectory();
  const t = blockType(b.kind)!;
  return (
    <>
      <Field q={tr('Название блока')}><input className="input" aria-label={tr('Название блока')} placeholder={t.title(b, d) || tr('Без названия')} maxLength={120} value={b.title} onChange={(e) => onChange({ ...b, title: e.target.value })} /></Field>
      <Field q={tr('Ширина')}><Segmented label={tr('Ширина')} value={b.width} onChange={(width) => onChange({ ...b, width })} options={(Object.keys(WIDTHS) as BlockWidth[]).map((w) => ({ value: w, label: tr(WIDTHS[w]) }))} /></Field>
      {closed ? <p className="hint">{tr('Данные этого блока вам не открыты, поэтому настроить их нельзя. Место, ширину и название менять можно.')}</p> : t.Settings && <t.Settings block={b} onChange={onChange} />}
      <button type="button" className="btn" onClick={onRemove}><Trash2 size={15} /> {tr('Убрать блок')}</button>
    </>
  );
}

function Constructor({ card }: { card: SectionCard }) {
  const [, go] = useLocation();
  const d = useDirectory();
  const wide = useWide(1041);
  const fresh = new URLSearchParams(useSearch()).get('new') !== null;
  const [name, setName] = useState(card.name);
  const [icon, setIcon] = useState(card.icon);
  const [blocks, setBlocks] = useState(card.blocks);
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState(false);
  const drag = useDragOrder(blocks, setBlocks);
  const block = blocks.find((b) => b.id === picked) ?? null;
  const dirty = JSON.stringify([name, icon, blocks]) !== JSON.stringify([card.name, card.icon, card.blocks]);
  const saved = useUnsaved(dirty);
  /** Числа в условиях во время ввода лежат строкой. */
  const ready = (b: Block): Block => {
    if (card.closed.includes(b.id)) return b;
    if (b.kind === 'base' && b.baseId) return { ...b, filter: cleanFilter(b.filter, [...(d.base(b.baseId)?.fields ?? []), ...EXTRA_FIELDS]) };
    if (b.kind !== 'report' || !b.config) return b;
    const { source, of } = b.config;
    return { ...b, config: clean(b.config, queryClient.getQueryData<SourceInfo>([`/reports/source?source=${source}${of ? `&of=${encodeURIComponent(of)}` : ''}`])) };
  };
  const save = useSend(() => api.patch(`/sections/${card.id}`, { name, icon, blocks: blocks.map(ready), version: card.version }), { refresh: ['/sections', '/me', '/menu', '/data'], onDone: () => { say(tr('Раздел сохранён')); saved(); go(`/s/${card.id}`); } });
  const add = (b: Block) => { setBlocks([...blocks, b]); setPicked(b.id); setAdding(false); };
  const change = (b: Block) => setBlocks((list) => list.map((x) => (x.id === b.id ? b : x)));
  const remove = (b: Block) => {
    const at = blocks.indexOf(b);
    setBlocks(blocks.filter((x) => x !== b));
    setPicked(null);
    say(tr('Блок убран'), () => setBlocks((list) => list.toSpliced(at, 0, b)));
  };
  const settings = block && <div className="rp-editor"><BlockSettings key={block.id} block={block} closed={card.closed.includes(block.id)} onChange={change} onRemove={() => remove(block)} /></div>;
  return (
    <div className="page vw sb-builder">
      <header className="sb-top">
        <Popover.Root>
          <Popover.Trigger asChild><button type="button" className="btn sb-icon" aria-label={tr('Значок раздела')}><Icon name={icon} size={20} /></button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="menu sb-icons" align="start" sideOffset={6}><IconPicker value={icon} onChange={setIcon} /></Popover.Content></Popover.Portal>
        </Popover.Root>
        <input className="input sb-name" aria-label={tr('Название раздела')} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => setAccess(true)}><Users size={15} /> {tr('Кому открыт')}</button>
          <Link href={dirty ? '/settings/sections' : `/s/${card.id}`} className="btn">{dirty ? tr('Отмена') : tr('Открыть раздел')}</Link>
          <button type="button" className="btn primary" disabled={!dirty || !name.trim() || save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button>
        </div>
      </header>
      <DeskHint />
      {fresh && <div className="rp-fresh"><p>{tr('Раздел создан. Пока его видит только администратор: откройте его ролям, когда будет готов.')}</p><button type="button" className="btn small" onClick={() => setAccess(true)}>{tr('Открыть ролям')}</button><AddToMenu kind="section" id={card.id} /></div>}
      <div className="rp-columns">
        <div className="sb-canvas" aria-label={tr('Страница')}>
          <Grid>
            {drag.list.map((b, i) => {
              const closed = card.closed.includes(b.id);
              return (
                <section key={b.id} className="sb" data-width={b.width} data-kind={b.kind} data-picked={picked === b.id || undefined} {...drag.row(i)}>
                  <div className="sb-handle">
                    <span className="sb-grip" {...drag.grip(i)} aria-hidden="true"><GripVertical size={16} /></span>
                    <button type="button" className="sb-pick" aria-pressed={picked === b.id} aria-label={tr('Настроить: {name}', { name: b.title || tr(blockType(b.kind)?.name ?? '') })} title={tr('Настроить')} onClick={() => setPicked(picked === b.id ? null : b.id)}>{tr(blockType(b.kind)?.name ?? '')}</button>
                    <IconButton label={tr('Раньше')} disabled={!i} onClick={() => drag.move(i, i - 1)}><ArrowUp size={15} /></IconButton>
                    <IconButton label={tr('Позже')} disabled={i === blocks.length - 1} onClick={() => drag.move(i, i + 1)}><ArrowDown size={15} /></IconButton>
                  </div>
                  <div inert className="sb-inside">{closed ? <p className="hint sb-none"><Lock size={14} aria-hidden="true" /> {tr('Данные этого блока вам не открыты')}</p> : <BlockBody block={b} section={card.id} draft />}</div>
                </section>
              );
            })}
          </Grid>
          {!blocks.length && <Empty title={tr('Страница пока пустая')} text={wide ? tr('Выберите первый блок справа. Данные в нём сразу настоящие.') : tr('Добавьте первый блок. Данные в нём сразу настоящие.')} />}
          {(!wide || block) && blocks.length < 40 && <button type="button" className="btn sb-add" onClick={() => { setPicked(null); if (!wide) setAdding(true); }}><Plus size={16} /> {tr('Добавить блок')}</button>}
        </div>
        {wide && (
          <aside className="sb-side" aria-label={block ? tr('Настройки блока') : tr('Блоки')}>
            <header><h2>{block ? tr(blockType(block.kind)!.name) : tr('Добавить блок')}</h2>{block && <IconButton label={tr('Закрыть настройки')} onClick={() => setPicked(null)}><X size={16} /></IconButton>}</header>
            {settings ?? <Gallery onAdd={add} />}
          </aside>
        )}
      </div>
      {!wide && block && <Dialog side open onOpenChange={() => setPicked(null)} title={tr(blockType(block.kind)!.name)}>{settings}</Dialog>}
      {!wide && adding && <Dialog side open onOpenChange={() => setAdding(false)} title={tr('Добавить блок')}><Gallery onAdd={add} /></Dialog>}
      <Dialog open={access} onOpenChange={setAccess} title={tr('Кому открыт раздел')}><RolesAccess object="section" id={card.id} hint={tr('Блоки с данными, на которые у роли нет прав, она не увидит.')} /></Dialog>
    </div>
  );
}
