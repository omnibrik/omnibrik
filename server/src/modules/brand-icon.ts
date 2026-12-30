// Значок CRM для экрана телефона: квадратный PNG нужного размера из логотипа компании. Без логотипа рисуется знак проекта на цвете компании.
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { LOGO, LOGO_INKS } from '@crm/shared/logo';

/** Точки по четыре байта: красный, зелёный, синий, непрозрачность. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}
export type Rgb = [number, number, number];
/** Те же цвета, что в web/src/styles.css для светлой темы. */
const INKS: Record<string, string> = {
  slate: '#4b5563', blue: '#1f62c9', teal: '#0b6e77', green: '#2b7a3d', gold: '#86650a', orange: '#a34a06', red: '#c02f38', pink: '#b83280', violet: '#6d4bc3', indigo: '#4453c4', brown: '#85543a', cyan: '#0b7596',
};
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const inkOf = (color: string | null): Rgb => rgb(INKS[color ?? ''] ?? '#1a1d1b');

const SIGN = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Логотип в 1 МБ может разворачиваться в гигабайты: такой не читаем. */
const MAX_POINTS = 6_000_000;

/** Читает обычный PNG. null: не PNG, испорчен, слишком большой или чересстрочный. */
export function readPng(file: Buffer): Pixels | null {
  try {
    if (!file.subarray(0, 8).equals(SIGN)) return null;
    const [width, height, depth, type, laced] = [file.readUInt32BE(16), file.readUInt32BE(20), file[24], file[25], file[28]];
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
    if (!channels || laced || !width || !height || width * height > MAX_POINTS) return null;
    const parts: Buffer[] = [];
    let palette: Buffer | null = null;
    let clear: Buffer | null = null;
    for (let at = 8; at + 12 <= file.length; ) {
      const size = file.readUInt32BE(at);
      const name = file.toString('latin1', at + 4, at + 8);
      const body = file.subarray(at + 8, at + 8 + size);
      if (name === 'IDAT') parts.push(body);
      else if (name === 'PLTE') palette = body;
      else if (name === 'tRNS') clear = body;
      at += 12 + size;
    }
    const row = Math.ceil((width * channels * depth) / 8);
    const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (row + 1) * height + 1024 });
    if (raw.length < (row + 1) * height) return null;
    const step = Math.max(1, (channels * depth) >> 3);
    const lines = new Uint8Array(row * height);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (row + 1)];
      for (let x = 0; x < row; x++) {
        const left = x >= step ? lines[y * row + x - step] : 0;
        const up = y ? lines[(y - 1) * row + x] : 0;
        const corner = x >= step && y ? lines[(y - 1) * row + x - step] : 0;
        let guess = 0;
        if (filter === 1) guess = left;
        else if (filter === 2) guess = up;
        else if (filter === 3) guess = (left + up) >> 1;
        else if (filter === 4) {
          const [toLeft, toUp, toCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - corner * 2)];
          guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
        }
        lines[y * row + x] = raw[y * (row + 1) + 1 + x] + guess;
      }
    }
    // Самый частый случай: точки уже лежат как нужно.
    if (depth === 8 && type === 6) return { width, height, data: lines };
    const most = 2 ** depth - 1;
    /** Значение канала как в файле. */
    const value = (x: number, y: number, c: number): number => {
      const i = x * channels + c;
      if (depth === 8) return lines[y * row + i];
      if (depth === 16) return (lines[y * row + i * 2] << 8) | lines[y * row + i * 2 + 1];
      return (lines[y * row + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7))) & most;
    };
    const shade = (v: number) => Math.round((v * 255) / most);
    const data = new Uint8Array(width * height * 4);
    for (let y = 0, o = 0; y < height; y++) {
      for (let x = 0; x < width; x++, o += 4) {
        const v = Array.from({ length: channels }, (_, c) => value(x, y, c));
        if (type === 3) {
          if (!palette || v[0] * 3 + 2 >= palette.length) return null;
          data.set([palette[v[0] * 3], palette[v[0] * 3 + 1], palette[v[0] * 3 + 2], clear?.[v[0]] ?? 255], o);
        } else if (type === 0 || type === 4) data.set([shade(v[0]), shade(v[0]), shade(v[0]), type === 4 ? shade(v[1]) : clear && v[0] === clear.readUInt16BE(0) ? 0 : 255], o);
        else data.set([shade(v[0]), shade(v[1]), shade(v[2]), type === 6 ? shade(v[3]) : clear && v.every((k, c) => k === clear!.readUInt16BE(c * 2)) ? 0 : 255], o);
      }
    }
    return { width, height, data };
  } catch {
    return null;
  }
}

function writePng(size: number, points: Uint8Array): Buffer {
  const chunk = (name: string, body: Buffer) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(name, 4, 'latin1');
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const lines = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) lines.set(points.subarray(y * size * 3, (y + 1) * size * 3), y * (size * 3 + 1) + 1);
  return Buffer.concat([SIGN, chunk('IHDR', head), chunk('IDAT', deflateSync(lines, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Прозрачные края у логотипа не считаются: иначе он стоял бы в значке мелко и сбоку. */
function bounds({ width, height, data }: Pixels): { x: number; y: number; w: number; h: number } {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 12) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? { x: 0, y: 0, w: width, h: height } : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** Картинка по центру квадрата. margin: доля края, которая остаётся пустой с каждой стороны. */
function place(p: Pixels, size: number, margin: number, back: Rgb): Uint8Array {
  const out = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) out.set(back, i * 3);
  const box = bounds(p);
  const room = size * (1 - margin * 2);
  const scale = Math.min(room / box.w, room / box.h);
  const [w, h] = [Math.max(1, Math.round(box.w * scale)), Math.max(1, Math.round(box.h * scale))];
  const [ox, oy] = [Math.round((size - w) / 2), Math.round((size - h) / 2)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Каждая точка значка это среднее по своему кусочку логотипа, поэтому тонкие линии не рвутся.
      const [x1, y1] = [box.x + (x * box.w) / w, box.y + (y * box.h) / h];
      const [x2, y2] = [Math.max(x1 + 1, box.x + ((x + 1) * box.w) / w), Math.max(y1 + 1, box.y + ((y + 1) * box.h) / h)];
      let [r, g, b, a, n] = [0, 0, 0, 0, 0];
      for (let sy = Math.floor(y1); sy < Math.min(y2, p.height); sy++) {
        for (let sx = Math.floor(x1); sx < Math.min(x2, p.width); sx++) {
          const i = (sy * p.width + sx) * 4;
          const alpha = p.data[i + 3];
          r += p.data[i] * alpha;
          g += p.data[i + 1] * alpha;
          b += p.data[i + 2] * alpha;
          a += alpha;
          n++;
        }
      }
      if (!a) continue;
      const cover = a / n / 255;
      const o = ((oy + y) * size + ox + x) * 3;
      for (const [c, sum] of [r, g, b].entries()) out[o + c] = Math.round((sum / a) * cover + back[c] * (1 - cover));
    }
  }
  return out;
}

/** Расстояние до прямоугольника со скруглением вокруг начала координат: внутри меньше нуля. */
const roundBox = (x: number, y: number, half: number, round: number): number => roundJoin(Math.abs(x) - half, Math.abs(y) - half, round);
/** Общая часть двух фигур со скруглённым углом там, где сходятся их края. */
const roundJoin = (a: number, b: number, round: number): number => Math.hypot(Math.max(a + round, 0), Math.max(b + round, 0)) + Math.min(Math.max(a, b) + round, 0) - round;

/** Знак проекта на цвете компании: те же размеры, что у рисунка на страницах. */
function mark(size: number, color: string | null): Uint8Array {
  const out = new Uint8Array(size * size * 3);
  const back = inkOf(color);
  const white = rgb(LOGO_INKS.tile[0]);
  // На цвете компании синий кирпич спорил бы с ним, поэтому там он просто светлее фона.
  const blue = color ? (back.map((c) => Math.round(c + (255 - c) * 0.6)) as Rgb) : rgb(LOGO_INKS.tile[1]);
  const { ring, brick } = LOGO;
  const scale = (size * 0.58) / LOGO.size;
  const shift = (size - LOGO.size * scale) / 2;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const [x, y] = [(px + 0.5 - shift) / scale, (py + 0.5 - shift) / scale];
      const [dx, dy] = [x - ring.x, y - ring.y];
      const round = Math.abs(Math.hypot(dx, dy) - (ring.outer + ring.inner) / 2) - (ring.outer - ring.inner) / 2;
      // Правая верхняя четверть вырезана: там стоит кирпич.
      const cut = dx > 0 && dy < 0 ? Math.min(dx, -dy) : -Math.hypot(Math.min(dx, 0), Math.max(dy, 0));
      const cover = (far: number) => Math.max(0, Math.min(1, 0.5 - far * scale));
      const [a, b] = [cover(roundJoin(round, cut, ring.round)), cover(roundBox(x - brick.x - brick.side / 2, y - brick.y - brick.side / 2, brick.side / 2, brick.round))];
      out.set(back.map((c, i) => Math.round(c * (1 - a - b) + white[i] * a + blue[i] * b)), (py * size + px) * 3);
    }
  }
  return out;
}

/**
 * picture: логотип или своя картинка для значка. own: картинку выбрали именно для значка, она занимает его целиком.
 * safe: значок, края которого телефон обрежет по своей форме, поэтому всё важное стоит ближе к середине.
 */
export function drawIcon(size: number, o: { picture: Pixels | null; own: boolean; color: string | null; safe: boolean }): Buffer {
  if (!o.picture) return writePng(size, mark(size, o.color));
  const { data } = o.picture;
  // Под своей картинкой цвет её угла, под логотипом белый: логотип рисуют для светлого фона.
  const back: Rgb = o.own && data[3] > 250 ? [data[0], data[1], data[2]] : [255, 255, 255];
  return writePng(size, place(o.picture, size, o.own ? (o.safe ? 0.1 : 0) : o.safe ? 0.2 : 0.13, back));
}
