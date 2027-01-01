// Голосовое из браузера в том виде, который играет у клиента. Звук здесь не сжимается заново: OPUS перекладывается из WebM в OGG как есть.
// Зачем: Chrome и Safari пишут OPUS в WebM, а голосовым в WhatsApp и Телеграме становится только OPUS в OGG.
//   WhatsApp: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/audio-messages
//   Телеграм: https://core.telegram.org/bots/api#sendvoice
// Форматы: OGG RFC 3533, OPUS в OGG RFC 7845, длина куска OPUS RFC 6716 (3.1), WebM RFC 8794 и 9559.

// ——— Чем записывать ———

export interface VoiceWay {
  /** Вид записи для MediaRecorder. */
  record: string;
  /** Что сделать потом: ничего, переложить в OGG, развернуть в WAV. */
  make: 'keep' | 'ogg' | 'wav';
  /** Вид готового файла. */
  mime: string;
  ext: string;
}
const OGG = 'audio/ogg;codecs=opus';
const WEBM = 'audio/webm;codecs=opus';
/** Просто «audio/mp4» в Chrome бывает и с OPUS внутри: такой файл в Safari и Instagram не играет. */
const MP4 = 'audio/mp4;codecs=mp4a.40.2';
/** accepts: что примет канал, лучшее первым. can: умеет ли браузер так писать. null: голосовое сюда не отправить. */
export function voiceWay(accepts: string[], can: (type: string) => boolean): VoiceWay | null {
  for (const mime of accepts) {
    if (mime === 'audio/ogg' && can(OGG)) return { record: OGG, make: 'keep', mime, ext: 'ogg' };
    if (mime === 'audio/ogg' && can(WEBM)) return { record: WEBM, make: 'ogg', mime, ext: 'ogg' };
    if (mime === 'audio/mp4' && can(MP4)) return { record: MP4, make: 'keep', mime, ext: 'm4a' };
    if (mime === 'audio/wav') {
      const record = [WEBM, MP4, OGG].find(can);
      if (record) return { record, make: 'wav', mime, ext: 'wav' };
    }
  }
  return null;
}

// ——— WebM: достать куски OPUS ———

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TRACKS = 0x1654ae6b;
const TRACK = 0xae;
const GROUP = 0xa0;
const BLOCK = 0xa1;
const SIMPLE = 0xa3;
const CODEC = 0x86;
const PRIVATE = 0x63a2;
const NUMBER = 0xd7;
/** Внутрь этих частей заходим, остальные пропускаем. */
const INSIDE = [SEGMENT, CLUSTER, TRACKS, TRACK, GROUP];

interface Opus {
  /** Заголовок OpusHead. */
  head: Uint8Array;
  packets: Uint8Array[];
}
/** Число переменной длины. keep: вместе с отметкой длины, так записаны id. null: файл кончился. */
function vint(b: Uint8Array, at: number, keep: boolean): { value: number; size: number; open: boolean } | null {
  if (at >= b.length || !b[at]) return null;
  const size = Math.clz32(b[at]) - 23;
  if (size > 8 || at + size > b.length) return null;
  let value = keep ? b[at] : b[at] & (0xff >> size);
  let open = !keep && value === 0xff >> size;
  for (let i = 1; i < size; i++) {
    value = value * 256 + b[at + i];
    open &&= b[at + i] === 0xff;
  }
  return { value, size, open };
}
export function opusOf(b: Uint8Array): Opus {
  const packets: Uint8Array[] = [];
  let head: Uint8Array | null = null;
  /** Дорожка, которую читаем сейчас. */
  let track = { no: 0, opus: false, head: null as Uint8Array | null };
  let ours = 0;
  const done = () => { if (track.opus && !ours) [ours, head] = [track.no, track.head]; };
  for (let at = 0; at < b.length;) {
    const id = vint(b, at, true);
    const size = id && vint(b, at + id.size, false);
    if (!id || !size) break;
    const from = at + id.size + size.size;
    if (id.value === TRACK) { done(); track = { no: 0, opus: false, head: null }; }
    if (INSIDE.includes(id.value)) { at = from; continue; }
    // Запись шла вживую, и длина не записана: такой бывает только часть, внутрь которой мы и так заходим.
    if (size.open) break;
    const body = b.subarray(from, from + size.value);
    // Обрыв записи посреди куска: он уже не доигрывается.
    if (body.length < size.value) break;
    at = from + size.value;
    if (id.value === CODEC) track.opus = new TextDecoder().decode(body).replace(/\0+$/, '') === 'A_OPUS';
    else if (id.value === PRIVATE) track.head = body;
    else if (id.value === NUMBER) track.no = body.reduce((n, x) => n * 256 + x, 0);
    else if (id.value === SIMPLE || id.value === BLOCK) {
      done();
      const no = vint(body, 0, false);
      if (!no || no.value !== ours) continue;
      // После номера дорожки: два байта времени и отметки. Склеенных кусков браузеры для OPUS не пишут.
      if (body[no.size + 2] & 0x06) throw new Error('laced');
      const packet = body.subarray(no.size + 3);
      if (packet.length) packets.push(packet);
    }
  }
  if (!ours || !packets.length) throw new Error('no opus');
  return { head: head ?? usualHead(), packets };
}
/** Один канал, 48 кГц, пропустить первые 312 отсчётов: так пишут кодировщики браузеров. */
const usualHead = (): Uint8Array => Uint8Array.of(...new TextEncoder().encode('OpusHead'), 1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0);

/** Сколько отсчётов при 48 кГц в куске OPUS. */
export function opusSamples(p: Uint8Array): number {
  const kind = p[0] >> 3;
  const one = kind < 12 ? [480, 960, 1920, 2880][kind & 3] : kind < 16 ? [480, 960][kind & 1] : [120, 240, 480, 960][kind & 3];
  const code = p[0] & 3;
  return one * (code === 0 ? 1 : code < 3 ? 2 : (p[1] ?? 0) & 63);
}

// ——— OGG ———

const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});
const crcOf = (b: Uint8Array): number => {
  let r = 0;
  for (const x of b) r = ((r << 8) ^ CRC[((r >>> 24) ^ x) & 255]) >>> 0;
  return r;
};
function page(packets: Uint8Array[], o: { first?: boolean; last?: boolean; samples: number; serial: number; no: number }): Uint8Array {
  const laces = packets.flatMap((p) => [...Array.from({ length: Math.floor(p.length / 255) }, () => 255), p.length % 255]);
  const out = new Uint8Array(27 + laces.length + packets.reduce((n, p) => n + p.length, 0));
  const v = new DataView(out.buffer);
  out.set(new TextEncoder().encode('OggS'));
  out[5] = (o.first ? 2 : 0) | (o.last ? 4 : 0);
  v.setBigUint64(6, BigInt(o.samples), true);
  v.setUint32(14, o.serial, true);
  v.setUint32(18, o.no, true);
  out[26] = laces.length;
  out.set(laces, 27);
  let at = 27 + laces.length;
  for (const p of packets) { out.set(p, at); at += p.length; }
  v.setUint32(22, crcOf(out), true);
  return out;
}
const join = (parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
/** Запись браузера в WebM становится голосовым в OGG. Звук тот же до последнего бита. */
export function webmToOgg(webm: Uint8Array, serial = 1): Uint8Array<ArrayBuffer> {
  const { head, packets } = opusOf(webm);
  const tags = Uint8Array.of(...new TextEncoder().encode('OpusTags'), 3, 0, 0, 0, ...new TextEncoder().encode('CRM'), 0, 0, 0, 0);
  const pages = [page([head], { first: true, samples: 0, serial, no: 0 }), page([tags], { samples: 0, serial, no: 1 })];
  // Первые отсчёты разгоняют кодировщик, их не слышно, но в счёт они входят.
  let samples = 0;
  let now: Uint8Array[] = [];
  let laces = 0;
  const put = (last: boolean) => { pages.push(page(now, { last, samples, serial, no: pages.length })); [now, laces] = [[], 0]; };
  let length = 0;
  for (const p of packets) {
    const need = Math.floor(p.length / 255) + 1;
    // Страница не длиннее 255 частей и примерно секунды: проигрыватель сможет перематывать.
    if (laces + need > 255 || length >= 48_000) { put(false); length = 0; }
    now.push(p);
    laces += need;
    samples += opusSamples(p);
    length += opusSamples(p);
  }
  put(true);
  return join(pages);
}

// ——— WAV ———

/** Звук без сжатия: 16 бит, один канал. Больше по размеру, зато играет везде. */
export function wavOf(sound: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + sound.length * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => out.set(new TextEncoder().encode(s), at);
  text(0, 'RIFF');
  v.setUint32(4, out.length - 8, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, sound.length * 2, true);
  for (const [i, x] of sound.entries()) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true);
  return out;
}
