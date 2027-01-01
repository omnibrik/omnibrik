import { EdgeLabelRenderer, Handle, Position, type EdgeProps, type NodeProps } from '@xyflow/react';
import { CircleCheck, CornerUpLeft, Flag, GitBranch, Play, Plus, Split } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import type { Step } from '@crm/shared/process';
import { allSteps, hasBranch, NOT_IN_LOOP, pointKey, type InsertPoint } from '@crm/shared/tree';
import { KIND_ICON } from '../../../ui/icons';
import { Dialog, Icon, Parts } from '../../../ui/kit';
import { isTouch, usePhone } from '../../../ui/media';
import { kindGroups } from '../model/catalog';
import { useStepFind } from './find';
import { makeStep } from '../model/edit';
import { anchors, type FlowEdge, type FlowNode, type NodeData } from '../model/layout';
import { joinParts } from '../model/text';
import { useStore } from '../store';
import { useCtx } from './context';

const Ports = () => (
  <>
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
  </>
);

function Shell({ id, data, className, children }: { id: string; data: NodeData; className: string; children: ReactNode }) {
  const select = useStore((s) => s.select);
  return (
    <div
      className={className}
      role="button"
      tabIndex={0}
      aria-label={`${data.info.label}: ${joinParts(data.info.title)}${data.no ? `, ${tr('шаг {no}', { no: data.no })}` : ''}`}
      aria-pressed={!!data.selected}
      data-color={data.info.color}
      data-selected={data.selected || undefined}
      data-bad={data.issue ? true : undefined}
      data-run={data.run}
      data-dim={data.dim || undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        select(id);
      }}
    >
      <Ports />
      {children}
    </div>
  );
}

function StartNode({ id, data }: NodeProps<FlowNode>) {
  return (
    <Shell id={id} data={data} className="node-start">
      <span className="node-kicker">
        <Play size={12} fill="currentColor" /> {tr('Старт')}
      </span>
      <span className="node-start-text" title={joinParts(data.info.title)}>{joinParts(data.info.title)}</span>
    </Shell>
  );
}

function CardNode({ id, data }: NodeProps<FlowNode>) {
  const { info, step, issue, run, live, no } = data;
  const KindIcon = KIND_ICON[step?.kind ?? 'task'];
  return (
    <Shell id={id} data={data} className="card">
      <div className="card-head">
        <span className="card-icon">
          <KindIcon size={14} />
        </span>
        {no && <span className="card-no" title={tr('Номер шага: по нему его узнают в списке значений')}>{no}</span>}
        <span className="card-who">{info.label}</span>
        {live ? (
          <span className="card-live">
            {live.late > 0 && <b className="late">{live.late}</b>}
            <b>{live.count}</b>
          </span>
        ) : run === 'passed' ? (
          <CircleCheck className="card-done" size={17} />
        ) : (
          info.aside && <span className="card-aside">{info.aside}</span>
        )}
      </div>
      <p className="card-title">
        <Parts parts={info.title} />
      </p>
      {(issue || info.detail) && <p className="card-detail">{issue ?? info.detail}</p>}
    </Shell>
  );
}

function ConditionNode({ id, data }: NodeProps<FlowNode>) {
  return (
    <Shell id={id} data={data} className="node-condition">
      <GitBranch size={17} />
      <span>{joinParts(data.info.title)}</span>
    </Shell>
  );
}

function ParallelNode({ id, data }: NodeProps<FlowNode>) {
  return (
    <Shell id={id} data={data} className="node-condition node-parallel">
      <Split size={16} />
      <span>{joinParts(data.info.title)}</span>
    </Shell>
  );
}

function GotoNode({ id, data }: NodeProps<FlowNode>) {
  return (
    <Shell id={id} data={data} className="node-goto">
      <CornerUpLeft size={16} />
      <span>
        <small>{tr('Вернуть на шаг')}</small>
        <span className="line">{data.issue ?? joinParts(data.info.title)}</span>
      </span>
    </Shell>
  );
}

function EndNode({ id, data }: NodeProps<FlowNode>) {
  if (data.step) {
    return (
      <Shell id={id} data={data} className="node-end">
        <Flag size={14} />
        <span className="line">{joinParts(data.info.title)}</span>
      </Shell>
    );
  }
  return (
    <div className="node-end node-finish" data-run={data.run} data-dim={data.dim || undefined}>
      <Ports />
      <Flag size={14} />
      {joinParts(data.info.title)}
    </div>
  );
}

function MergeNode({ data }: NodeProps<FlowNode>) {
  const text = joinParts(data.info.title);
  return (
    <div className={text ? 'node-merge' : 'node-dot'} data-run={data.run} data-dim={data.dim || undefined}>
      <Ports />
      {text}
    </div>
  );
}

const SlotNode = ({ data }: NodeProps<FlowNode>) => (
  <div className="node-slot" data-run={data.run}>
    <Ports />
  </div>
);

export const nodeTypes = {
  start: StartNode,
  card: CardNode,
  condition: ConditionNode,
  parallel: ParallelNode,
  goto: GotoNode,
  end: EndNode,
  merge: MergeNode,
  slot: SlotNode,
};

/** Кнопка «+» на линии: меню шагов по клику и место для перетаскивания. */
function PlusSpot({ point, x, y }: { point: InsertPoint; x: number; y: number }) {
  const [open, setOpen] = useState(false);
  const { ctx } = useCtx();
  const phone = usePhone();
  // Внутри «Для каждой строки» часть шагов невозможна, поэтому их и не предлагаем.
  const { branch } = point;
  const looped = open && branch !== null && allSteps(ctx.def.steps).some((s) => s.kind === 'each' && hasBranch(s, branch));
  const put = (step: Step) => {
    setOpen(false);
    useStore.getState().insert(step, point);
  };
  const dragging = useStore((s) => s.drag !== null);
  const hot = useStore((s) => s.drop === pointKey(point));
  const style = { transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` };
  if (dragging) {
    return (
      <div className="drop nodrag nopan" data-hot={hot || undefined} style={style}>
        {hot ? tr('Поставить сюда') : null}
      </div>
    );
  }
  if (phone) {
    return (
      <>
        <button type="button" className="plus nodrag nopan" aria-label={tr('Добавить шаг сюда')} style={style} onClick={() => setOpen(true)}><Plus size={14} strokeWidth={2.4} /></button>
        <StepDialog open={open} onOpenChange={setOpen} looped={looped} put={put} />
      </>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="plus nodrag nopan" aria-label={tr('Добавить шаг сюда')} style={style}>
          <Plus size={14} strokeWidth={2.4} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu step-menu" side="right" align="center" sideOffset={8} collisionPadding={12}>
          <p className="menu-title">{tr('Какой шаг добавить?')}</p>
          <StepMenu looped={looped} put={put} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Все шаги списком с поиском на весь экран: там, где список слева не помещается. */
export function StepDialog({ open, onOpenChange, looped = false, put }: { open: boolean; onOpenChange: (open: boolean) => void; looped?: boolean; put: (step: Step) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange} title={tr('Какой шаг добавить?')}><div className="step-list">{open && <StepMenu looped={looped} put={put} />}</div></Dialog>;
}

function StepMenu({ looped, put }: { looped: boolean; put: (step: Step) => void }) {
  const { blocks, makeBlock, ctx } = useCtx();
  const groups = kindGroups(!!ctx.world.aiOn).map((g) => ({ ...g, kinds: looped ? g.kinds.filter((k) => !NOT_IN_LOOP.includes(k.kind)) : g.kinds })).filter((g) => g.kinds.length);
  const find = useStepFind(groups, blocks, (x) => put('kind' in x ? makeStep(x.kind.kind) : makeBlock(x.block)), !isTouch());
  return (
    <>
      {find.field}
      {find.none}
      {find.groups.map((g) => (
        <div key={g.name} className="menu-group" role="group" aria-label={g.name}>
          {g.kinds.map((k) => {
            const KindIcon = KIND_ICON[k.kind];
            return (
              <button key={k.kind} type="button" className="menu-item" title={k.hint} data-best={k.kind === find.best || undefined} onClick={() => put(makeStep(k.kind))}>
                <KindIcon size={16} />
                <span>{k.name}<small>{k.hint}</small></span>
              </button>
            );
          })}
        </div>
      ))}
      {find.blocks.length > 0 && (
        <div className="menu-group" role="group" aria-label={tr('Свои блоки')}>
          {find.blocks.map((b) => (
            <button key={b.id} type="button" className="menu-item" title={b.about} onClick={() => put(makeBlock(b))}>
              <Icon name={b.icon} size={16} />
              <span>{b.name}{b.about && <small>{b.about}</small>}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function roundedPath(points: [number, number][], r = 12): string {
  const clean = points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
  let d = `M${clean[0][0]},${clean[0][1]}`;
  for (let i = 1; i < clean.length; i++) {
    const [x, y] = clean[i];
    const next = clean[i + 1];
    if (!next) {
      d += `L${x},${y}`;
      break;
    }
    const [px, py] = clean[i - 1];
    const a = Math.hypot(x - px, y - py);
    const b = Math.hypot(next[0] - x, next[1] - y);
    const k = Math.min(r, a / 2, b / 2);
    d += `L${x - ((x - px) / a) * k},${y - ((y - py) / a) * k}`;
    d += `Q${x},${y} ${x + ((next[0] - x) / b) * k},${y + ((next[1] - y) / b) * k}`;
  }
  return d;
}

function FlowLine({ source, target, sourceX: sx, sourceY: sy, targetX: tx, targetY: ty, data }: EdgeProps<FlowEdge>) {
  const editable = useStore((s) => s.mode === 'map' && !s.run && !s.viewing && !!s.item?.grant.edit && !s.item.archived);
  // Линии снятой со схемы карточки прячем, чтобы они не тянулись за ней.
  const lifted = useStore((s) => !!s.drag && 'move' in s.drag && (s.drag.move === source || s.drag.move === target));
  const shape = data?.shape ?? 'line';
  const at = anchors(shape, sx, sy, tx, ty);
  const straight = Math.abs(sx - tx) < 0.5;
  // Пустая ветка состоит из двух линий: перекрываем стык, чтобы не было разрыва.
  const top = source.startsWith('slot-') ? sy - 3 : sy;
  const path = roundedPath(
    straight
      ? [[sx, top], [tx, ty]]
      : [[sx, top], [sx, at.turn], [tx, at.turn], [tx, ty]],
  );
  if (lifted) return null;
  return (
    <>
      <path className="line-path" d={path} fill="none" data-passed={data?.passed || undefined} />
      <EdgeLabelRenderer>
        {data?.label && (
          <span
            className="branch-label"
            data-passed={data.passed || undefined}
            style={{ transform: `translate(-50%, -50%) translate(${at.label.x}px, ${at.label.y}px)` }}
          >
            {data.label}
          </span>
        )}
        {data?.point && editable && <PlusSpot point={data.point} x={at.plus.x} y={at.plus.y} />}
      </EdgeLabelRenderer>
    </>
  );
}

export const edgeTypes = { flow: FlowLine };
