// Запросы отчётов и запись значений: деньги, доли, время, сравнение с прошлым.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney, toMajor } from '@crm/shared/money';
import type { Amount, Cell, Period, ReportConfig, ReportResult } from '@crm/shared/report';
import { commonSamples, funnelSample, type ReportSample } from '@crm/shared/report-samples';
import { api, steady, type ApiFail } from '../../app/api';
import type { DirectoryView } from '../../app/session';

/** Где живёт отчёт: сохранённый, блок раздела или черновик. От места зависит только адрес. */
export interface Place {
  url: string;
  /** Описание черновика уходит вместе с запросом. */
  config?: ReportConfig;
  /** Показатель главной: у него нет ни периода, ни выгрузки. */
  fixed?: boolean;
}
export const savedPlace = (id: string): Place => ({ url: `/data/reports/${id}` });
export const blockPlace = (section: string, block: string): Place => ({ url: `/data/sections/${section}/${block}` });
export const draftPlace = (config: ReportConfig): Place => ({ url: '/data/reports', config });

export type Range = Pick<Period, 'kind' | 'from' | 'to' | 'days'>;
export const bodyOf = (place: Place, period?: Range): object => ({ ...(place.config ? { config: place.config } : {}), ...(period ? { period } : {}) });
export function useReport(place: Place | null, period?: Range, every?: number) {
  const body = place ? bodyOf(place, period) : {};
  return steady(useQuery<ReportResult, ApiFail>({
    queryKey: [`${place?.url}/run`, body], queryFn: () => api.post<ReportResult>(`${place!.url}/run`, body), enabled: !!place, placeholderData: keepPreviousData, refetchInterval: every,
  }));
}

// ——— Значения ———

export type MeasureInfo = ReportResult['measures'][number];
/** Время в часах обычными словами: «3 ч 20 мин», «2 дн 5 ч». */
export function duration(hours: number): string {
  const min = Math.round(hours * 60);
  if (min < 1) return tr('меньше минуты');
  if (min < 60) return tr('{n} мин', { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? tr('{h} ч {m} мин', { h, m: min % 60 }) : tr('{h} ч', { h });
  const d = Math.floor(h / 24);
  return d < 10 && h % 24 ? tr('{d} дн {h} ч', { d, h: h % 24 }) : tr('{d} дн', { d });
}
export function one(a: Amount, m: MeasureInfo): string {
  if (m.fn === 'share') return tr('{n} %⟨доля⟩', { n: a.v.toLocaleString(locale(), { maximumFractionDigits: 1 }) });
  if (a.c) return formatMoney(Math.round(a.v), a.c);
  if (m.field?.unit === 'hours') return duration(a.v);
  return a.v.toLocaleString(locale(), { maximumFractionDigits: 2 });
}
/** Пустая сумма это ноль, а у среднего и крайних значений считать не из чего. */
export const show = (cell: Cell | undefined, m: MeasureInfo): string => (cell?.length ? cell.map((a) => one(a, m)).join(' + ') : m.fn === 'sum' || m.fn === 'count' ? '0' : '–');
/** Число для оси и длины полосы: деньги в основных единицах. */
export const plot = (cell: Cell | undefined, code: string | null): number | null => {
  const a = cell?.find((x) => x.c === code);
  return a ? (a.c ? toMajor(a.v, a.c) : a.v) : null;
};
export const codesOf = (cells: (Cell | undefined)[]): (string | null)[] => {
  const list = [...new Set(cells.flatMap((c) => c?.map((a) => a.c) ?? []))].sort();
  return list.length ? list : [null];
};
/** Одна ось на график: вместе рисуются только показатели одной природы. */
export const unitOf = (m: MeasureInfo): string => (m.fn === 'share' ? '%' : m.fn === 'count' ? 'n' : m.field?.type === 'money' || m.field?.resultType === 'money' ? 'money' : (m.field?.unit ?? 'number'));
export const compactNumber = (v: number): string => v.toLocaleString(locale(), { notation: 'compact', maximumFractionDigits: 1 });

export interface Delta {
  /** На сколько процентов изменилось. null: раньше было пусто, считать не от чего. */
  percent: number | null;
  up: boolean;
  /** Хорошо это или плохо для показателя. */
  tone: 'good' | 'bad' | 'same';
}
export function deltaOf(now: Cell | undefined, was: Cell | undefined, m: MeasureInfo): Delta | null {
  if ((now?.length ?? 0) > 1 || (was?.length ?? 0) > 1 || (now?.[0] && was?.[0] && now[0].c !== was[0].c)) return null;
  const [a, b] = [now?.[0]?.v ?? 0, was?.[0]?.v ?? 0];
  if (a === b) return { percent: 0, up: false, tone: 'same' };
  const up = a > b;
  const change = b ? Math.abs((a - b) / b) * 100 : null;
  // Меньше того, что видно после округления: стрелка рядом с нулём только сбивает.
  if (change !== null && change < 0.05) return { percent: 0, up: false, tone: 'same' };
  return { percent: change, up, tone: up === (m.good === 'up') ? 'good' : 'bad' };
}
export const percent = (n: number): string => tr('{n} %⟨доля⟩', { n: n.toLocaleString(locale(), { maximumFractionDigits: n < 10 ? 1 : 0 }) });
/** Готовые отчёты для конструктора. Этапы есть у одного процесса, а не у всех сразу, поэтому воронка начинает с первого подходящего. */
export function readySamples(d: DirectoryView): ReportSample[] {
  const process = d.processes.find((p) => p.published && !p.isBlock && p.grant.watch !== 'none');
  return [...commonSamples(tr), ...(process ? [funnelSample(process.id, tr)] : [])];
}
