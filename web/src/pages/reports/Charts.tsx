// Графики по датам. Остальные виды нарисованы обычной разметкой в Result.tsx, поэтому библиотека графиков грузится, только когда нужна.
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { compactNumber } from './data';

export interface Series {
  id: string;
  name: string;
  color: string;
  /** Прошлый период: рисуется приглушённо и под основными. */
  past?: boolean;
}
export interface Point {
  key: string | null;
  label: string;
  /** Полная подпись для подсказки. */
  full: string;
  values: Record<string, number | null>;
  /** Готовые подписи значений: деньги и время уже словами. */
  texts: Record<string, string>;
}
interface Props {
  kind: 'bars' | 'line';
  points: Point[];
  series: Series[];
  stacked: boolean;
  goal: number | null;
  height: number;
  onPick: (key: string | null, series: string) => void;
}
const TICK = { fill: 'var(--ink-2)', fontSize: 12.5 };

function Tip({ active, payload, series }: { active?: boolean; payload?: readonly { payload?: Point }[]; series: Series[] }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="chart-tip">
      <p>{p.full}</p>
      {series.filter((s) => p.texts[s.id] !== undefined).map((s) => <p key={s.id}><i style={{ background: s.color }} /><b>{p.texts[s.id]}</b> {s.name}</p>)}
    </div>
  );
}

export default function Charts({ kind, points, series, stacked, goal, height, onPick }: Props) {
  const data = points.map((p) => ({ ...p, ...Object.fromEntries(series.map((s) => [`v:${s.id}`, p.values[s.id] ?? null])) }));
  const axes = [
    <CartesianGrid key="grid" vertical={false} stroke="var(--line)" />,
    <XAxis key="x" dataKey="label" tickLine={false} axisLine={false} tick={TICK} minTickGap={12} interval="equidistantPreserveStart" />,
    <YAxis key="y" tickFormatter={compactNumber} tickLine={false} axisLine={false} width={52} tick={TICK} allowDecimals={points.some((p) => Object.values(p.values).some((v) => v !== null && !Number.isInteger(v)))} />,
    <ReferenceLine key="zero" y={0} stroke="var(--line-2)" />,
    ...(goal === null ? [] : [<ReferenceLine key="goal" y={goal} stroke="var(--ink-2)" strokeDasharray="5 4" ifOverflow="extendDomain" />]),
  ];
  const margin = { top: 8, right: 10, bottom: 0, left: 0 };
  if (kind === 'line') {
    // Прошлый период рисуется первым, чтобы нынешний лежал поверх.
    const order = [...series.filter((s) => s.past), ...series.filter((s) => !s.past)];
    return (
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={data} margin={margin} onClick={(e) => { const p = data[Number(e.activeTooltipIndex)]; if (p) onPick(p.key, series[0].id); }}>
          {axes}
          <Tooltip cursor={{ stroke: 'var(--line-2)' }} content={(p) => <Tip active={p.active} payload={p.payload as never} series={series} />} />
          {order.map((s) => (
            <Line key={s.id} dataKey={`v:${s.id}`} name={s.name} type="linear" stroke={s.color} strokeWidth={s.past ? 1.5 : 2} strokeOpacity={s.past ? 0.6 : 1} strokeLinecap="round" strokeLinejoin="round" connectNulls={false} isAnimationActive={false}
              dot={points.length <= 14 && !s.past ? { r: 4, fill: s.color, stroke: 'var(--surface)', strokeWidth: 2 } : false} activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2 }} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }
  const top = series.at(-1)?.id;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={margin} barGap={2} barCategoryGap="24%" stackOffset="sign">
        {axes}
        <Tooltip cursor={{ fill: 'color-mix(in srgb, var(--ink) 5%, transparent)' }} content={(p) => <Tip active={p.active} payload={p.payload as never} series={series} />} />
        {series.map((s) => (
          <Bar key={s.id} dataKey={`v:${s.id}`} name={s.name} fill={s.color} stackId={stacked && !s.past ? 'all' : undefined} maxBarSize={24} radius={!stacked || s.id === top ? [4, 4, 0, 0] : 0} isAnimationActive={false}
            stroke={stacked ? 'var(--surface)' : undefined} strokeWidth={stacked ? 1 : 0} cursor="pointer" onClick={(e) => onPick((e as unknown as { payload: Point }).payload.key, s.id)} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
