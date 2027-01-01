// Часы компании: какая сейчас там дата и какому моменту соответствует её время.
const formats = new Map<string, Intl.DateTimeFormat>();
function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formats.set(tz, f);
  }
  return f;
}

/**
 * Chrome и Node зовут эти пояса по-старому. В Ubuntu и Debian старые названия лежат в отдельном пакете tzdata-legacy, и база без него
 * на них отвечает ошибкой. Поэтому система знает пояса по нынешним названиям: их понимают все.
 */
const RENAMED: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'America/Catamarca': 'America/Argentina/Catamarca', 'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk', 'America/Indianapolis': 'America/Indiana/Indianapolis', 'America/Jujuy': 'America/Argentina/Jujuy', 'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza', 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon', 'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe', 'Europe/Kiev': 'Europe/Kyiv', 'Pacific/Enderbury': 'Pacific/Kanton', 'Pacific/Ponape': 'Pacific/Pohnpei', 'Pacific/Truk': 'Pacific/Chuuk',
};
/** Нынешнее название пояса. Такого пояса нет: ошибка RangeError. Сдвиг вида «+05:00» это не пояс: база понимает его наоборот. */
export function zoneName(tz: string): string {
  const known = new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  if (/^[+-]/.test(known) || known === 'Etc/Unknown') throw new RangeError(`Invalid time zone specified: ${tz}`);
  return RENAMED[known] ?? known;
}
/** Пояс этого компьютера или браузера. */
export function ownZone(): string {
  try {
    return zoneName(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return 'UTC';
  }
}
/** Пояс компании. Сервер и браузер узнают его при запуске, до этого действует пояс самого компьютера. */
let ours: string | null = null;
export const setZone = (tz: string | null | undefined): void => void (ours = tz ?? null);
export const ourZone = (): string => ours ?? ownZone();
/** Все пояса, из которых можно выбирать. */
export const zoneNames = (): string[] => [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone').map((z) => RENAMED[z] ?? z)])];

/** Последний день, который помещается в дату. На экране он не даёт набрать год из пяти цифр. */
export const LAST_DAY = '9999-12-31';
/** День по Гринвичу. После 31.12.9999 он не помещается в свой вид: «+010000-01» меньше любой даты, и перебор дней не кончился бы никогда. Поэтому дальше края счёт обрывается ошибкой RangeError. */
export function isoDay(ms: number): string {
  const s = new Date(ms).toISOString();
  if (s.length > 24) throw new RangeError('Invalid time value');
  return s.slice(0, 10);
}
/** «2026-11» и сколько месяцев прибавить. */
export const addMonths = (month: string, n: number): string => isoDay(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)).slice(0, 7);
/** Счёт у края календаря: null, если такого дня уже нет. */
export function inCalendar<T>(count: () => T): T | null {
  try {
    return count();
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}

/** Дата и минуты с начала суток по часам компании. Неизвестный пояс: ошибка RangeError. */
export function zoned(at: Date, tz: string): { date: string; minutes: number } {
  const p = Object.fromEntries(format(tz).formatToParts(at).map((x) => [x.type, x.value]));
  // Год меньше тысячного приходит без нулей впереди, такая дата потом не читается.
  return { date: `${p.year.padStart(4, '0')}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) + Number(p.second) / 60 };
}
/** Сегодня по часам компании. Гринвич здесь не годится: вечером в Америке у него уже завтра. */
export const ourToday = (): string => zoned(new Date(), ourZone()).date;
/** Пояс нынешним сдвигом: «<+0530>-05:30». Для базы, которая его названия не знает. Знак у неё обратный, так принято в POSIX. */
export function shiftName(tz: string, at = new Date()): string {
  const seen = zoned(at, tz);
  const shift = Math.round((Date.parse(`${seen.date}T00:00:00Z`) - at.getTime()) / 60_000 + seen.minutes);
  const [h, m] = [Math.floor(Math.abs(shift) / 60), Math.abs(shift) % 60].map((n) => String(n).padStart(2, '0'));
  return shift < 0 ? `<-${h}${m}>+${h}:${m}` : `<+${h}${m}>-${h}:${m}`;
}
/** Момент, когда на часах компании указанные дата и время. */
export function instant(date: string, time: string, tz: string): Date {
  const want = Date.parse(`${date}T${time}:00Z`);
  // Дня «2027-99-99» нет: отдаём такой же негодный момент, как new Date, а не падаем.
  if (Number.isNaN(want)) return new Date(want);
  let at = want;
  const off = () => {
    const seen = zoned(new Date(at), tz);
    return want - (Date.parse(`${seen.date}T00:00:00Z`) + Math.round(seen.minutes * 60_000));
  };
  // Второй проход нужен рядом с переводом часов.
  for (let i = 0; i < 2; i++) at += off();
  // Такого времени в этот день нет: часы перевели через него. Берём позже, а не раньше, иначе полночь оказалась бы во вчерашнем дне.
  at += Math.max(0, off());
  return new Date(at);
}
