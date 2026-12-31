// Календарь в формате iCalendar (RFC 5545). Его читают Google, Apple и Outlook.
import { inCalendar, isoDay } from './zone.ts';

export interface IcsEvent {
  /** Постоянный: по нему календарь узнаёт прежнее событие, когда у него сменилась дата. */
  uid: string;
  title: string;
  about: string;
  url: string;
  /** Весь день: 'ГГГГ-ММ-ДД'. Или точное время. */
  at: string | Date;
  /** Для события на несколько дней: первый день, когда оно уже закончилось. */
  free?: string;
  /** Сколько длится событие с точным временем. */
  minutes?: number;
  changed: Date;
}
const stamp = (d: Date) => `${d.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
const clean = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
const bytes = new TextEncoder();
/** Строка длиннее 75 байт переносится: продолжение начинается с пробела. Букву из нескольких байт рвать нельзя. */
function fold(line: string): string {
  const out: string[] = [];
  let part = '';
  let size = 0;
  for (const c of line) {
    const n = bytes.encode(c).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(part);
      [part, size] = ['', 0];
    }
    part += c;
    size += n;
  }
  return [...out, part].join('\r\n ');
}
/** Когда событие кончается. После 31.12.9999 дня нет, и строки тоже: без неё событие длится один день, а с точным временем кончается сразу. */
function endOf({ at, free, minutes = 30 }: IcsEvent): string[] {
  if (typeof at === 'string') {
    const next = free && free > at ? free : inCalendar(() => isoDay(Date.parse(`${at}T00:00:00Z`) + 86_400_000));
    return next ? [`DTEND;VALUE=DATE:${next.replaceAll('-', '')}`] : [];
  }
  const end = new Date(at.getTime() + minutes * 60_000);
  return end.getUTCFullYear() > 9999 ? [] : [`DTEND:${stamp(end)}`];
}

export function toIcs(name: string, events: IcsEvent[]): string {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM//Calendar//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${clean(name)}`, `NAME:${clean(name)}`,
    // Просьба обновлять раз в час. Outlook её слушает, Google решает сам.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    ...events.flatMap((e) => [
      'BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp(e.changed)}`, `LAST-MODIFIED:${stamp(e.changed)}`,
      typeof e.at === 'string' ? `DTSTART;VALUE=DATE:${e.at.replaceAll('-', '')}` : `DTSTART:${stamp(e.at)}`, ...endOf(e),
      `SUMMARY:${clean(e.title)}`, `DESCRIPTION:${clean(e.about ? `${e.about}\n${e.url}` : e.url)}`, `URL:${e.url}`, 'TRANSP:TRANSPARENT', 'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
