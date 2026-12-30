// Рабочее время. Стоит ли заявка слишком долго, считаем по рабочим часам компании: иначе после выходных «застряло» бы всё сразу.
import { instant, minutesOf, nextDate, weekday, zoned, type Workdays } from '../engine/time.ts';

const MINUTE = 60_000;
/** Сколько дней дописывать назад за один раз. */
const CHUNK = 60;
/** Дальше этого в прошлое не смотрим. */
const FAR = 3 * 366;

export class WorkClock {
  /** Минут в рабочем дне. */
  readonly day: number;
  private readonly w: Workdays;
  /** Рабочие дни по порядку: начало, конец и сколько рабочих минут прошло до начала. */
  private days: { from: number; to: number; before: number }[] = [];
  /** Самый ранний день, который уже разобран. */
  private first: string;
  private left = FAR;

  constructor(w: Workdays, now = new Date()) {
    this.w = w;
    this.day = minutesOf(w.to) - minutesOf(w.from);
    this.first = nextDate(zoned(now, w.timezone).date, 3);
    this.more();
  }
  /** Дописывает ещё кусок прошлого. */
  private more(): boolean {
    if (this.left <= 0) return false;
    const { days, holidays, from, to, timezone } = this.w;
    const list = this.days;
    for (let i = 0; i < CHUNK; i++) {
      this.first = nextDate(this.first, -1);
      if (days.includes(weekday(this.first)) && !holidays.includes(this.first)) list.unshift({ from: instant(this.first, from, timezone).getTime(), to: instant(this.first, to, timezone).getTime(), before: 0 });
    }
    this.left -= CHUNK;
    let sum = 0;
    for (const d of list) {
      d.before = sum;
      sum += (d.to - d.from) / MINUTE;
    }
    return true;
  }
  /** Сколько рабочих минут накопилось к этому моменту от начала разобранного. */
  private at(ms: number): number {
    let [a, b] = [0, this.days.length];
    while (a < b) {
      const i = (a + b) >> 1;
      if (this.days[i].from <= ms) a = i + 1;
      else b = i;
    }
    const d = this.days[a - 1];
    return d ? d.before + (Math.min(ms, d.to) - d.from) / MINUTE : 0;
  }
  private reach(ms: number): void {
    while ((this.days[0]?.from ?? Infinity) > ms && this.more());
  }
  /** Рабочих минут между двумя моментами. */
  minutes(from: Date, to: Date): number {
    this.reach(from.getTime());
    return Math.max(0, this.at(to.getTime()) - this.at(from.getTime()));
  }
  /** Момент, с которого до now прошло столько рабочих минут. */
  before(now: Date, minutes: number): Date {
    let goal = this.at(now.getTime()) - minutes;
    while (goal < 0 && this.more()) goal = this.at(now.getTime()) - minutes;
    const d = this.days.findLast((x) => x.before <= goal);
    return new Date(d ? d.from + (goal - d.before) * MINUTE : 0);
  }
}

let known: { key: string; clock: WorkClock } | null = null;
/** Одни и те же часы на весь день: разбирать календарь на каждый запрос незачем. */
export function clockOf(w: Workdays): WorkClock {
  const key = JSON.stringify([w, zoned(new Date(), w.timezone).date]);
  if (known?.key !== key) known = { key, clock: new WorkClock(w) };
  return known.clock;
}

export function median(list: number[]): number | null {
  if (!list.length) return null;
  const s = list.toSorted((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}
