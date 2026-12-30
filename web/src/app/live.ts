// Живые обновления. Без HTTPS браузер держит с одним адресом не больше шести соединений, причём на все вкладки сразу. Поток занимает одно навсегда,
// поэтому у седьмой вкладки CRM не загружалось бы ничего. Поток есть только у вкладки, которую видно: новости она пересказывает остальным,
// а спрятанная отпускает своё соединение, как только узнаёт, что рядом есть видимая.
interface Told { topic?: string; here?: true; ask?: true; again?: true }
/** EventSource и BroadcastChannel, но проверить порядок можно и без браузера. */
type On = ((e: any) => void) | null;
interface Stream { onmessage: On; onopen: On; onerror: On; readonly readyState: number; close(): void }
export interface LiveParts {
  stream: () => Stream;
  /** Соседние вкладки того же места: рабочая система и пробная копия друг друга не слышат. */
  near: { postMessage(x: unknown): void; onmessage: On; close(): void } | null;
  visible: () => boolean;
  onTopic: (topic: string) => void;
  /** Новости могли пропасть: всё, что прочитано раньше этого мига, читается заново. */
  onGap: (before: number) => void;
  /** Через сколько пробовать снова, если сервер ответил ошибкой. */
  pause: () => number;
}
export interface Live {
  shown(): void;
  hidden(): void;
  /** Страница уходит, но может вернуться кнопкой «Назад». */
  release(): void;
  stop(): void;
  readonly open: boolean;
}

const CLOSED = 2;
/** Столько ждём ответа соседей, прежде чем спрятанная вкладка откроет свой поток. */
const ASK = 400;
export function startLive(p: LiveParts): Live {
  let source: Stream | null = null;
  let later: ReturnType<typeof setTimeout> | undefined;
  /** Потока какое-то время не было, и новости могли пропасть. */
  let lost = false;
  const tell = (x: Told) => p.near?.postMessage(x);
  const shut = () => {
    clearTimeout(later);
    source?.close();
    source = null;
  };
  const open = () => {
    if (source) return;
    clearTimeout(later);
    const mine = (source = p.stream());
    mine.onmessage = (e: { data: string }) => {
      const { topic } = JSON.parse(e.data) as { topic: string };
      p.onTopic(topic);
      tell({ topic });
    };
    mine.onopen = () => {
      tell({ here: true });
      if (!lost) return;
      lost = false;
      p.onGap(Date.now());
      tell({ again: true });
    };
    mine.onerror = () => {
      lost = true;
      // После обрыва браузер подключается сам, а после ответа с ошибкой, например от прокси при перезапуске, бросает навсегда.
      if (mine.readyState !== CLOSED || source !== mine) return;
      shut();
      later = setTimeout(open, p.pause());
    };
  };
  if (p.near) p.near.onmessage = ({ data }: { data: Told }) => {
    // Со своим потоком пересказ не нужен: иначе каждая новость пришла бы дважды.
    if (data.topic && !source) p.onTopic(data.topic);
    else if (data.again && !source) p.onGap(Date.now());
    else if (data.ask && source && p.visible()) tell({ here: true });
    else if (data.here && !p.visible()) shut();
  };
  const hidden = () => tell({ ask: true });
  if (p.visible() || !p.near) open();
  else {
    // Вкладку открыли в фоне. Ответит сосед: его поток и послушаем.
    later = setTimeout(open, ASK);
    hidden();
  }
  return {
    get open() { return !!source; },
    shown() {
      if (source) return;
      lost = true;
      open();
    },
    hidden,
    release: shut,
    stop() {
      shut();
      if (p.near) p.near.onmessage = null;
      p.near?.close();
    },
  };
}
