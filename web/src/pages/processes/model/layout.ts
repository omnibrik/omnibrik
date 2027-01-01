import type { Edge, Node } from '@xyflow/react';
import { tr } from '@crm/shared/i18n';
import type { Branch, Step } from '@crm/shared/process';
import { branchesOf, closesAfter, pointKey, type InsertPoint } from '@crm/shared/tree';
import type { Ctx } from './context';
import { branchText, describe, joinParts, startParts, type Info } from './text';

export const CARD_W = 260;
const GAP = 48;
const FAN = 96;
const JOIN = 60;
const SIDE = 32;
const EMPTY_W = 140;
const CLOSED_W = 200;
const TITLE_FONT = "500 15px 'Onest Variable'";
/** Условие запуска бывает длинным. Столько же строк показывает .node-start-text. */
const START_LINES = 6;

export type NodeKind = 'start' | 'card' | 'condition' | 'parallel' | 'merge' | 'slot' | 'goto' | 'end';

export type NodeData = {
  info: Info;
  step?: Step;
  /** Номер, если рядом есть шаги с таким же названием. */
  no?: number;
  selected?: boolean;
  issue?: string;
  run?: 'passed' | 'current';
  dim?: boolean;
  live?: { count: number; late: number };
};
export type FlowNode = Node<NodeData, NodeKind>;

/** Форма линии: прямая, расходящаяся к веткам или сходящаяся после них. */
export type LineShape = 'line' | 'fan' | 'join';
export type LineData = { shape: LineShape; label?: string; point?: InsertPoint; passed?: boolean };
export type FlowEdge = Edge<LineData, 'flow'>;

export interface DropPoint {
  key: string;
  point: InsertPoint;
  x: number;
  y: number;
}
export interface Plan {
  nodes: FlowNode[];
  edges: FlowEdge[];
  points: DropPoint[];
  left: number;
  width: number;
  height: number;
}

let ctx: CanvasRenderingContext2D | null = null;
function lineCount(text: string, width: number, most = 2): number {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return 2;
  ctx.font = TITLE_FONT;
  let lines = 1;
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) {
      lines++;
      line = word;
    } else line = next;
  }
  return Math.min(most, lines);
}

function sizeOf(step: Step, info: Info, hasIssue: boolean): [NodeKind, number, number] {
  const title = joinParts(info.title);
  switch (step.kind) {
    case 'condition':
      return ['condition', CARD_W, 28 + lineCount(title, 186) * 20];
    case 'parallel':
      return ['parallel', 168, 40];
    case 'goto':
      return ['goto', CARD_W, 36 + lineCount(title, 196) * 18];
    case 'end':
      return ['end', 200, 40];
    default:
      return ['card', CARD_W, 57 + lineCount(title, 224) * 20 + (info.detail || hasIssue ? 22 : 0)];
  }
}

const widthOf = (steps: Step[]): number => (steps.length ? Math.max(...steps.map(stepWidth)) : EMPTY_W);
/** Ветка вместе со своим концом: «Отказ» заканчивается отдельной отметкой, а не сходится с соседней веткой. */
const laneWidth = (step: Step, b: Branch): number => Math.max(widthOf(b.steps), closesAfter(step, b.id) ? CLOSED_W : 0);
function stepWidth(step: Step): number {
  const inner = branchesOf(step);
  if (!inner.length) return CARD_W;
  return Math.max(CARD_W, inner.reduce((sum, b) => sum + laneWidth(step, b), 0) + SIDE * (inner.length - 1));
}

/** Где на линии стоят подпись ветки и кнопка «+». */
export function anchors(shape: LineShape, sx: number, sy: number, tx: number, ty: number) {
  if (shape === 'fan') return { turn: sy + 20, label: { x: tx, y: sy + 42 }, plus: { x: tx, y: sy + 71 } };
  if (shape === 'join') return { turn: ty - 20, label: { x: sx, y: sy + 20 }, plus: { x: sx, y: sy + 21 } };
  const mid = (sy + ty) / 2;
  return { turn: mid, label: { x: tx, y: mid }, plus: { x: tx, y: mid } };
}

interface From {
  id: string;
  x: number;
  shape: LineShape;
  label?: string;
}

export function layout(ctx: Ctx, issues: Map<string, string>): Plan {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const points: DropPoint[] = [];
  const blank: Info = { label: '', title: [] };

  const addNode = (id: string, type: NodeKind, cx: number, y: number, w: number, h: number, data: NodeData) => {
    nodes.push({
      id,
      type,
      position: { x: cx - w / 2, y },
      width: w,
      height: h,
      measured: { width: w, height: h },
      draggable: !!data.step,
      data,
    });
  };
  const link = (from: From, fromY: number, to: string, tx: number, ty: number, point?: InsertPoint) => {
    edges.push({
      id: `${from.id}>${to}`,
      type: 'flow',
      source: from.id,
      target: to,
      // Иначе программа чтения с экрана произносит «Edge from pay_big to pay_approve». Порядок шагов она узнаёт из самих шагов.
      ariaRole: 'presentation',
      // null библиотека понимает, а в её типах его забыли.
      ariaLabel: null as unknown as undefined,
      data: { shape: from.shape, label: from.label, point },
    });
    if (point) points.push({ key: pointKey(point), point, ...anchors(from.shape, from.x, fromY, tx, ty).plus });
  };

  const place = (steps: Step[], branch: string | null, cx: number, top: number, start: From | null) => {
    let y = top;
    let from = start;
    steps.forEach((step, index) => {
      const info = describe(step, ctx);
      const [type, w, h] = sizeOf(step, info, issues.has(step.id));
      const ty = y + (from?.shape === 'fan' ? FAN : GAP);
      addNode(step.id, type, cx, ty, w, h, { step, info, no: ctx.numbers.get(step.id) });
      if (from) link(from, y, step.id, cx, ty, { branch, index });
      y = ty + h;

      const inner = branchesOf(step);
      if (!inner.length) {
        from = step.kind === 'goto' || step.kind === 'end' ? null : { id: step.id, x: cx, shape: 'line' };
        return;
      }

      const widths = inner.map((b) => laneWidth(step, b));
      let left = cx - (widths.reduce((a, b) => a + b, 0) + SIDE * (inner.length - 1)) / 2;
      const tails: { from: From; y: number; point?: InsertPoint }[] = [];
      let bottom = y;
      inner.forEach((b, i) => {
        const bx = left + widths[i] / 2;
        left += widths[i] + SIDE;
        const entry: From = { id: step.id, x: cx, shape: 'fan', label: branchText(b, ctx) };
        const closed = closesAfter(step, b.id) ? `closed-${b.id}` : null;
        const close = (from: From, fromY: number, ty: number) => {
          addNode(closed!, 'end', bx, ty, CLOSED_W, 40, { info: { label: '', title: [{ text: tr('Закрыта отказом') }] } });
          link(from, fromY, closed!, bx, ty, { branch: b.id, index: b.steps.length });
          bottom = Math.max(bottom, ty + 40);
        };
        if (closed && !b.steps.length) return close(entry, y, y + FAN);
        if (!b.steps.length) {
          const slot = `slot-${b.id}`;
          addNode(slot, 'slot', bx, y + FAN, 1, 1, { info: blank });
          link(entry, y, slot, bx, y + FAN, { branch: b.id, index: 0 });
          tails.push({ from: { id: slot, x: bx, shape: 'join' }, y: y + FAN + 1 });
          bottom = Math.max(bottom, y + FAN - JOIN + 28);
          return;
        }
        const r = place(b.steps, b.id, bx, y, entry);
        if (closed && r.from) return close(r.from, r.y, r.y + GAP);
        if (r.from) {
          tails.push({ from: { ...r.from, shape: 'join' }, y: r.y, point: { branch: b.id, index: b.steps.length } });
        }
        bottom = Math.max(bottom, r.y);
      });

      if (!tails.length) {
        y = bottom;
        from = null;
        return;
      }
      const merge = `merge-${step.id}`;
      const after = step.kind === 'parallel' ? (step.join === 'all' ? tr('Когда готовы все ветки') : tr('Когда готова первая ветка')) : step.kind === 'each' ? tr('Когда пройдены все строки') : '';
      const wide = !!after;
      const my = bottom + JOIN;
      const mh = wide ? 30 : 8;
      addNode(merge, 'merge', cx, my, wide ? 212 : 8, mh, {
        info: {
          label: '',
          title: wide ? [{ text: after }] : [],
        },
      });
      for (const t of tails) link(t.from, t.y, merge, cx, my, t.point);
      y = my + mh;
      from = { id: merge, x: cx, shape: 'line' };
    });
    return { y, from };
  };

  const startInfo: Info = { label: tr('Старт'), title: startParts(ctx) };
  const startH = 38 + lineCount(joinParts(startInfo.title), 220, START_LINES) * 20;
  addNode('start', 'start', 0, 0, CARD_W, startH, { info: startInfo });
  const tail = place(ctx.def.steps, null, 0, startH, { id: 'start', x: 0, shape: 'line' });
  let height = tail.y;
  if (tail.from) {
    const y = tail.y + GAP;
    addNode('finish', 'end', 0, y, 120, 40, { info: { label: '', title: [{ text: tr('Конец') }] } });
    link(tail.from, tail.y, 'finish', 0, y, { branch: null, index: ctx.def.steps.length });
    height = y + 40;
  }

  const xs = nodes.flatMap((n) => [n.position.x, n.position.x + (n.width ?? 0)]);
  const left = Math.min(...xs);
  return { nodes, edges, points, left, width: Math.max(...xs) - left, height };
}
