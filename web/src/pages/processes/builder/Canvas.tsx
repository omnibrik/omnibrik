import {
  Background,
  BackgroundVariant,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type OnNodesChange,
} from '@xyflow/react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useShallow } from 'zustand/shallow';
import { tr } from '@crm/shared/i18n';
import { hasBranch, isSamePlace, locate } from '@crm/shared/tree';
import { useDirectory } from '../../../app/session';
import { IconButton } from '../../../ui/kit';
import { TOUCH, useMedia, usePhone } from '../../../ui/media';
import { layout, type DropPoint, type FlowEdge, type FlowNode } from '../model/layout';
import { rolesIn } from '../model/text';
import { useStore } from '../store';
import { useCtx } from './context';
import { edgeTypes, nodeTypes } from './nodes';
import { useLive } from './SidePanels';

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Размеры карточек зависят от шрифта, поэтому ждём его загрузки. */
function useFonts() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    document.fonts.load("500 15px 'Onest Variable'", tr('Шаг')).finally(() => setReady(true));
  }, []);
  return ready;
}

/** Плавно переводит карточки на новые места, линии едут вместе с ними. */
function useGlide(target: FlowNode[], reset: string, nudge: number) {
  const [nodes, setNodes] = useState(target);
  const at = useRef(new Map<string, { x: number; y: number }>());
  const lastReset = useRef(reset);
  useEffect(() => {
    const from = lastReset.current === reset ? new Map(at.current) : new Map<string, { x: number; y: number }>();
    lastReset.current = reset;
    const show = (t: number) => {
      const next = target.map((n) => {
        const p = from.get(n.id);
        if (!p || t >= 1) return n;
        return {
          ...n,
          position: { x: p.x + (n.position.x - p.x) * t, y: p.y + (n.position.y - p.y) * t },
        };
      });
      at.current = new Map(next.map((n) => [n.id, n.position]));
      setNodes(next);
    };
    const moved = target.some((n) => {
      const p = from.get(n.id);
      return p && (Math.abs(p.x - n.position.x) > 0.5 || Math.abs(p.y - n.position.y) > 0.5);
    });
    if (!moved || calm.matches || document.hidden) {
      show(1);
      return;
    }
    let raf = 0;
    const began = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / 260);
      show(1 - (1 - t) ** 3);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, reset, nudge]);
  return [nodes, setNodes, at] as const;
}

function nearest(points: DropPoint[], x: number, y: number, limit = Infinity): DropPoint | null {
  let best: DropPoint | null = null;
  let min = limit;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < min) {
      min = d;
      best = p;
    }
  }
  return best;
}

function ZoomBar({ onFit }: { onFit: () => void }) {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const duration = calm.matches ? 0 : 200;
  return (
    <div className="zoom">
      <IconButton label={tr('Мельче')} side="top" onClick={() => flow.zoomOut({ duration })}>
        <Minus size={16} />
      </IconButton>
      <span>{Math.round(zoom * 100)}%</span>
      <IconButton label={tr('Крупнее')} side="top" onClick={() => flow.zoomIn({ duration })}>
        <Plus size={16} />
      </IconButton>
      <IconButton label={tr('Показать всё')} side="top" onClick={onFit}>
        <Maximize size={15} />
      </IconButton>
    </div>
  );
}

function RoleFilter() {
  const { ctx } = useCtx();
  const d = useDirectory();
  const focus = useStore((s) => s.focusRole);
  const setFocus = useStore((s) => s.setFocusRole);
  const roles = rolesIn(ctx.def).flatMap((id) => d.role(id) ?? []);
  if (!roles.length) return null;
  return (
    <div className="legend" role="group" aria-label={tr('Выделить шаги роли')}>
      {roles.map((r) => (
        <button
          key={r.id}
          type="button"
          aria-pressed={focus === r.id}
          data-off={(focus && focus !== r.id) || undefined}
          onClick={() => setFocus(focus === r.id ? null : r.id)}
        >
          <i className="dot" data-color={r.color} />
          {r.name}
        </button>
      ))}
    </div>
  );
}

function Board() {
  const { ctx, issues, editable } = useCtx();
  const id = useStore((s) => `${s.item?.id}:${s.viewing?.version ?? ''}`);
  const { selected, mode, run, focusRole, reveal, drag, viewing } = useStore(
    useShallow((s) => ({ selected: s.selected, mode: s.mode, run: s.run, focusRole: s.focusRole, reveal: s.reveal, drag: s.drag, viewing: s.viewing })),
  );
  const { steps } = ctx.def;
  const { select, insert, move, setDrag, setDrop, view, restore } = useStore.getState();
  const fonts = useFonts();
  const flow = useReactFlow();
  const phone = usePhone();
  // Пальцем по карточке двигают схему, а не шаг: порядок меняют кнопками в панели шага.
  const touch = useMedia(TOUCH);
  const box = useRef<HTMLDivElement>(null);
  const [nudge, setNudge] = useState(0);

  const issueOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of issues) if (!map.has(i.stepId)) map.set(i.stepId, i.text);
    return map;
  }, [issues]);

  const plan = useMemo(() => layout(ctx, issueOf), [ctx, issueOf, fonts]);
  const now = useLive(mode === 'live').data;
  const live = mode === 'live' ? (now?.steps ?? null) : null;
  const visited = useMemo(() => new Set(run?.visited), [run]);

  const target = useMemo(
    () =>
      plan.nodes.map((n): FlowNode => {
        const step = n.data.step;
        const role = step && 'who' in step && step.who?.kind === 'role' ? step.who.roleId : null;
        const here = step && live?.[step.id];
        const state = !run ? undefined : run.current === n.id ? 'current' : visited.has(n.id) ? 'passed' : undefined;
        return {
          ...n,
          draggable: n.draggable && mode === 'map' && !run && editable && !touch,
          data: {
            ...n.data,
            selected: selected === n.id,
            issue: run || mode === 'live' ? undefined : issueOf.get(n.id),
            run: state,
            dim: run ? !state : focusRole ? !!step && role !== focusRole : false,
            live: here ? { count: here.count, late: here.late } : undefined,
          },
        };
      }),
    [plan, selected, issueOf, run, visited, focusRole, live, mode, editable, touch],
  );
  const edges = useMemo(
    () =>
      plan.edges.map((e): FlowEdge => {
        const passed = !!run && visited.has(e.source) && (visited.has(e.target) || run.current === e.target);
        return passed ? { ...e, data: { ...e.data!, passed } } : e;
      }),
    [plan, run, visited],
  );

  const [nodes, setNodes, at] = useGlide(target, `${id}:${fonts}`, nudge);
  const onNodesChange = useCallback<OnNodesChange<FlowNode>>(
    (changes) => setNodes((ns) => changes.applyTo(ns)),
    [setNodes],
  );

  const planRef = useRef(plan);
  planRef.current = plan;
  useEffect(() => {
    const w = box.current?.clientWidth ?? 800;
    // На телефоне схема целиком стала бы нечитаемой: показываем начало, остальное листают.
    const zoom = Math.min(1, Math.max(phone ? 0.8 : 0.5, (w - (phone ? 24 : 56)) / planRef.current.width));
    flow.setViewport({ x: w / 2, y: 68, zoom });
  }, [id, fonts, flow, phone]);

  // Холст меняет ширину, когда прячется список шагов: держим схему по центру.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let last = el.clientWidth;
    const watch = new ResizeObserver(() => {
      const shift = (el.clientWidth - last) / 2;
      last = el.clientWidth;
      if (!shift) return;
      const v = flow.getViewport();
      flow.setViewport({ ...v, x: v.x + shift });
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [flow]);

  const shown = useRef(0);
  const bring = useCallback((stepId: string) => {
    const el = box.current;
    const n = planRef.current.nodes.find((x) => x.id === stepId);
    if (!n || !el) return false;
    const { x, y, zoom } = flow.getViewport();
    const w = (n.width ?? 0) * zoom;
    const h = (n.height ?? 0) * zoom;
    const left = n.position.x * zoom + x;
    const top = n.position.y * zoom + y;
    if (left > 12 && top > (phone ? 12 : 60) && left + w < el.clientWidth - 12 && top + h < el.clientHeight - (phone ? 12 : 64)) return true;
    // Размер берём у самого холста: библиотека узнаёт о выехавшей панели позже.
    void flow.setViewport({ x: el.clientWidth / 2 - n.position.x * zoom - w / 2, y: el.clientHeight / 2 - n.position.y * zoom - h / 2, zoom }, { duration: calm.matches ? 0 : 320 });
    return true;
  }, [flow, phone]);
  useEffect(() => {
    if (reveal && shown.current !== reveal.n && bring(reveal.id)) shown.current = reveal.n;
  }, [reveal, plan, bring]);
  // На телефоне панель шага занимает низ экрана: выбранный шаг поднимаем в то, что осталось.
  useEffect(() => {
    if (phone && selected) bring(selected);
  }, [phone, selected, bring]);

  const fitAll = () => {
    const el = box.current;
    if (!el) return;
    const [top, bottom, side] = [60, 66, 24];
    const w = el.clientWidth;
    const h = el.clientHeight - top - bottom;
    const zoom = Math.min(1, Math.max(0.3, Math.min((w - side * 2) / plan.width, h / plan.height)));
    flow.setViewport(
      { x: w / 2 - (plan.left + plan.width / 2) * zoom, y: top + Math.max(0, (h - plan.height * zoom) / 2), zoom },
      { duration: calm.matches ? 0 : 260 },
    );
  };

  const under = (e: DragEvent) => {
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    return nearest(plan.points, p.x, p.y);
  };
  /** Куда встанет перетаскиваемая карточка; null, если она останется на месте. */
  const landing = (n: FlowNode) => {
    const from = locate(steps, n.id);
    if (!from) return null;
    const free = plan.points.filter((p) => !p.point.branch || !hasBranch(from.step, p.point.branch));
    const spot = nearest(free, n.position.x + (n.width ?? 0) / 2, n.position.y + 20, 170);
    return spot && !isSamePlace(from, spot.point) ? spot : null;
  };

  return (
    <div
      ref={box}
      className="canvas"
      data-dragging={drag ? true : undefined}
      onDragOver={(e) => {
        if (!drag) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDrop(under(e)?.key ?? null);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setDrop(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        const spot = under(e);
        if (drag && 'make' in drag && spot) insert(drag.make(), spot.point);
        else setDrag(null);
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, n) => {
          if (n.id === 'start' || n.data.step) select(n.id);
        }}
        onPaneClick={() => select(null)}
        onNodeDragStart={(_, n) => setDrag({ move: n.id })}
        onNodeDrag={(_, n) => setDrop(landing(n)?.key ?? null)}
        onNodeDragStop={(_, n) => {
          at.current.set(n.id, n.position);
          const spot = landing(n);
          setDrag(null);
          if (spot) move(n.id, spot.point);
          else setNudge((x) => x + 1);
        }}
        nodeDragThreshold={5}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        onMove={(_, v) => box.current?.style.setProperty('--zoom', String(v.zoom))}
        panOnScroll
        minZoom={0.3}
        maxZoom={1.4}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.4} />
      </ReactFlow>
      {viewing ? (
        <div className="viewing" role="status">
          {tr('Версия {version}, только просмотр', { version: viewing.version })}
          <button type="button" className="btn small" onClick={() => void restore(viewing.version)}>{tr('Вернуть в черновик')}</button>
          <button type="button" className="btn small" onClick={() => view(null)}>{tr('К черновику')}</button>
        </div>
      ) : <RoleFilter />}
      {!steps.length && !drag && editable && (
        <p className="canvas-hint">{phone ? tr('Нажмите «+» на линии, чтобы добавить первый шаг') : tr('Перетащите первый шаг слева или нажмите «+» на линии')}</p>
      )}
      <ZoomBar onFit={fitAll} />
    </div>
  );
}

export const Canvas = () => (
  <ReactFlowProvider>
    <Board />
  </ReactFlowProvider>
);
