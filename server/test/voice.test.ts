// Голосовое из браузера: OPUS перекладывается из WebM в OGG без потерь, страницы OGG целы, WAV собран верно, вид записи выбран под канал.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opusOf, opusSamples, voiceWay, wavOf, webmToOgg } from '@crm/shared/voice';

const bytes = (...parts: (number | number[] | Uint8Array | string)[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => (typeof p === 'number' ? [p] : typeof p === 'string' ? [...new TextEncoder().encode(p)] : [...p])));
const OPEN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
/** Часть WebM. open: длина неизвестна, так пишут живую запись Chrome и Safari. */
const el = (id: number[], body: Uint8Array, open = false): Uint8Array => bytes(id, open ? OPEN : [0x10 | (body.length >>> 24), (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255], body);
const HEAD = bytes('OpusHead', 1, 1, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0);
const track = (no: number, codec: string, head?: Uint8Array) => el([0xae], bytes(el([0xd7], bytes(no)), el([0x86], bytes(codec)), ...(head ? [el([0x63, 0xa2], head)] : [])));
/** TOC 0x78: 20 миллисекунд, один кадр. */
const packet = (seed: number, size: number) => bytes(0x78, Array.from({ length: size - 1 }, (_, i) => (i * 7 + seed * 13) & 255));
const block = (no: number, p: Uint8Array, flags = 0x80) => el([0xa3], bytes(0x80 | no, 0, 0, flags, p));
function webm(packets: Uint8Array[], o: { open?: boolean; head?: Uint8Array; noise?: boolean; tail?: Uint8Array } = {}): Uint8Array {
  const clusters = [packets.slice(0, 3), packets.slice(3)].map((list) => el([0x1f, 0x43, 0xb6, 0x75], bytes(el([0xe7], bytes(0)), ...list.flatMap((p) => (o.noise ? [block(1, bytes(1, 2, 3)), block(2, p)] : [block(1, p)]))), o.open));
  const tracks = el([0x16, 0x54, 0xae, 0x6b], bytes(...(o.noise ? [track(1, 'V_VP8'), track(2, 'A_OPUS', o.head)] : [track(1, 'A_OPUS', o.head)])));
  return bytes(el([0x1a, 0x45, 0xdf, 0xa3], bytes(el([0x42, 0x82], bytes('webm')))), el([0x18, 0x53, 0x80, 0x67], bytes(tracks, ...clusters, o.tail ?? []), o.open));
}

function crc(b: Uint8Array): number {
  let r = 0;
  for (const x of b) {
    r = (r ^ (x << 24)) >>> 0;
    for (let i = 0; i < 8; i++) r = (r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1) >>> 0;
  }
  return r;
}
/** Разбирает OGG по RFC 3533 и проверяет каждую страницу. */
function ogg(b: Uint8Array): { packets: Uint8Array[]; pages: { type: number; samples: number }[] } {
  const v = new DataView(b.buffer, b.byteOffset);
  const packets: Uint8Array[] = [];
  const pages: { type: number; samples: number }[] = [];
  let part: number[] = [];
  for (let at = 0; at < b.length;) {
    assert.equal(new TextDecoder().decode(b.subarray(at, at + 4)), 'OggS');
    const laces = b.subarray(at + 27, at + 27 + b[at + 26]);
    const from = at + 27 + laces.length;
    const end = from + laces.reduce((n, x) => n + x, 0);
    const copy = b.slice(at, end);
    copy.fill(0, 22, 26);
    assert.equal(v.getUint32(at + 22, true), crc(copy), 'сумма страницы');
    assert.equal(v.getUint32(at + 18, true), pages.length, 'номер страницы');
    pages.push({ type: b[at + 5], samples: Number(v.getBigUint64(at + 6, true)) });
    let p = from;
    for (const x of laces) {
      part.push(...b.subarray(p, p + x));
      p += x;
      if (x < 255) { packets.push(Uint8Array.from(part)); part = []; }
    }
    at = end;
  }
  assert.equal(part.length, 0);
  return { packets, pages };
}

test('куски OPUS переходят в OGG все до одного, и живая запись тоже', () => {
  const list = [packet(1, 60), packet(2, 255), packet(3, 254), packet(4, 700), packet(5, 1), packet(6, 510)];
  for (const o of [{ head: HEAD }, { head: HEAD, open: true }, { head: HEAD, noise: true }, {}]) {
    const { packets, pages } = ogg(webmToOgg(webm(list, o)));
    assert.deepEqual(packets[0], HEAD);
    assert.equal(new TextDecoder().decode(packets[1].subarray(0, 8)), 'OpusTags');
    assert.deepEqual(packets.slice(2), list);
    assert.deepEqual([pages[0].type, pages.at(-1)!.type, pages.at(-1)!.samples], [2, 4, 6 * 960]);
  }
});
test('длинная запись делится на страницы по секунде, счёт времени растёт', () => {
  const list = Array.from({ length: 500 }, (_, i) => packet(i, 80));
  const { packets, pages } = ogg(webmToOgg(webm(list, { head: HEAD, open: true })));
  assert.equal(packets.length, 502);
  assert.equal(pages.length, 2 + 10);
  assert.deepEqual(pages.slice(2).map((p) => p.samples), Array.from({ length: 10 }, (_, i) => (i + 1) * 48_000));
});
test('оборванная и чужая запись: что успело записаться, играет, остальное честно отвергнуто', () => {
  const list = [packet(1, 60), packet(2, 60), packet(3, 60), packet(4, 60)];
  const whole = webm(list, { head: HEAD, open: true });
  assert.equal(opusOf(whole.subarray(0, whole.length - 10)).packets.length, 3);
  for (const bad of [new Uint8Array(), bytes('это не запись'), webm([], { head: HEAD }), bytes(...Array.from({ length: 200 }, (_, i) => (i * 31) & 255))]) assert.throws(() => webmToOgg(bad));
  assert.throws(() => webmToOgg(webm(list, { head: HEAD, tail: el([0x1f, 0x43, 0xb6, 0x75], block(1, packet(1, 20), 0x82)) })), /laced/);
});
test('сколько длится кусок OPUS', () => {
  // SILK 60 мс, гибрид 20 мс, CELT 2,5 мс, два кадра по 20, три кадра по 20.
  assert.deepEqual([[3 << 3], [13 << 3], [16 << 3], [(15 << 3) | 1], [(15 << 3) | 3, 3]].map((p) => opusSamples(Uint8Array.from(p))), [2880, 960, 120, 1920, 2880]);
});
test('WAV: заголовок и громкость в пределах', () => {
  const b = wavOf(Float32Array.of(0, 1, -1, 2, -2), 16_000);
  const v = new DataView(b.buffer);
  assert.deepEqual([b.length, v.getUint32(24, true), v.getUint16(22, true), v.getUint32(40, true)], [54, 16_000, 1, 10]);
  assert.deepEqual([44, 46, 48, 50, 52].map((at) => v.getInt16(at, true)), [0, 32767, -32767, 32767, -32767]);
});
test('вид записи выбирается под канал и браузер', () => {
  const chrome = (x: string) => ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2'].includes(x);
  const firefox = (x: string) => ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus'].includes(x);
  const safari = (x: string) => x === 'audio/mp4;codecs=mp4a.40.2';
  const way = (accepts: string[], can: (x: string) => boolean) => { const w = voiceWay(accepts, can); return w && `${w.make} ${w.mime}`; };
  assert.deepEqual([chrome, firefox, safari].map((can) => way(['audio/ogg', 'audio/mp4'], can)), ['ogg audio/ogg', 'keep audio/ogg', 'keep audio/mp4']);
  assert.deepEqual([chrome, firefox, safari].map((can) => way(['audio/wav', 'audio/mp4'], can)), ['wav audio/wav', 'wav audio/wav', 'wav audio/wav']);
  assert.deepEqual([chrome, firefox, safari].map((can) => way(['audio/mp4', 'audio/wav'], can)), ['keep audio/mp4', 'wav audio/wav', 'keep audio/mp4']);
  assert.deepEqual([way([], chrome), way(['audio/ogg'], () => false), way(['audio/ogg'], safari)], [null, null, null]);
});
