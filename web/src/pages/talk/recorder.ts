// Запись голосового. Пишет браузер, а в вид, который примет канал и проиграет клиент, приводит shared/src/voice.ts.
import { useEffect, useRef, useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { voiceWay, wavOf, webmToOgg, type VoiceWay } from '@crm/shared/voice';
import { say } from '../../ui/toast';

/** Дольше голосовых не бывает: обычно это забытая запись. */
const LONGEST = 10 * 60;
/** Речи хватает. Чем меньше файл, тем скорее он дойдёт: WhatsApp сам проигрывает голосовое до 512 КБ, это почти три минуты. */
const BITS = 24_000;
const RATE = 16_000;

async function fileOf(sound: Blob, way: VoiceWay): Promise<File> {
  const bytes = await sound.arrayBuffer();
  const ready = way.make === 'keep' ? bytes
    : way.make === 'ogg' ? webmToOgg(new Uint8Array(bytes), Math.floor(Math.random() * 0xffffffff))
      // Браузер сам разворачивает звук и сводит его к одному каналу и нужной частоте.
      : wavOf((await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes)).getChannelData(0), RATE);
  const time = new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }).replaceAll(':', '-');
  return new File([ready], `${tr('Голосовое {time}', { time })}.${way.ext}`, { type: way.mime });
}
const reason = (e: unknown): string => {
  const name = (e as { name?: string }).name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return tr('Браузер не дал доступ к микрофону. Разрешите его в настройках сайта, рядом с адресом страницы');
  if (name === 'NotFoundError') return tr('Микрофон не найден. Подключите его и попробуйте снова');
  if (name === 'NotReadableError') return tr('Микрофон занят другой программой');
  return tr('Записать голосовое не получилось. Попробуйте ещё раз');
};

export interface Recorder {
  /** Записать здесь можно: браузер умеет, канал примет. */
  can: boolean;
  /** Каким видом звука выйдет запись: audio/wav, когда лучшего браузер не умеет. */
  mime?: string;
  state: 'off' | 'asking' | 'on' | 'making';
  seconds: number;
  start: () => void;
  /** keep: оставить запись, иначе она пропадёт. */
  stop: (keep: boolean) => void;
}
export function useRecorder(accepts: string[] | undefined, onFile: (f: File) => Promise<unknown>): Recorder {
  const [state, setState] = useState<Recorder['state']>('off');
  const [seconds, setSeconds] = useState(0);
  const live = useRef<((keep: boolean) => void) | null>(null);
  const gone = useRef(false);
  const ready = useRef(onFile);
  ready.current = onFile;
  // Ушли со страницы посреди записи: микрофон отпускаем, а сказанное остаётся в черновике.
  useEffect(() => { gone.current = false; return () => { gone.current = true; live.current?.(true); }; }, []);
  const way = accepts?.length && typeof MediaRecorder !== 'undefined' ? voiceWay(accepts, (type) => MediaRecorder.isTypeSupported(type)) : null;

  const begin = async (as: VoiceWay) => {
    if (!navigator.mediaDevices) return say(tr('Микрофон браузер даёт только сайту с адресом https. Откройте CRM по такому адресу'));
    setState('asking');
    let mic: MediaStream | null = null;
    let desk: AudioContext | null = null;
    const free = () => { for (const t of mic?.getTracks() ?? []) t.stop(); void desk?.close().catch(() => {}); live.current = null; };
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (gone.current) return free();
      // Микрофон бывает и с двумя каналами, а голосовое в WhatsApp обязано быть с одним.
      desk = new AudioContext();
      await desk.resume();
      const out = new MediaStreamAudioDestinationNode(desk, { channelCount: 1, channelCountMode: 'explicit' });
      desk.createMediaStreamSource(mic).connect(out);
      const recorder = new MediaRecorder(out.stream, { mimeType: as.record, audioBitsPerSecond: as.mime === 'audio/mp4' ? BITS * 2 : BITS });
      const parts: Blob[] = [];
      const began = performance.now();
      const clock = setInterval(() => {
        const now = (performance.now() - began) / 1000;
        setSeconds(Math.floor(now));
        if (now >= LONGEST) live.current?.(true);
      }, 250);
      let keep = true;
      recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      recorder.onstop = async () => {
        clearInterval(clock);
        free();
        setSeconds(0);
        // Случайное касание кнопки: полсекунды тишины никому не нужны.
        if (!keep || performance.now() - began < 700) return setState('off');
        setState('making');
        try {
          await ready.current(await fileOf(new Blob(parts, { type: as.record }), as));
        } catch (e) {
          console.error(e);
          say(reason(e));
        }
        setState('off');
      };
      // Микрофон выдернули или отобрали: что успело записаться, остаётся.
      for (const t of mic.getTracks()) t.onended = () => live.current?.(true);
      live.current = (wanted) => { keep = wanted; if (recorder.state !== 'inactive') recorder.stop(); };
      recorder.start(1000);
      setSeconds(0);
      setState('on');
    } catch (e) {
      free();
      setState('off');
      say(reason(e));
    }
  };
  return { can: !!way, mime: way?.mime, state, seconds, start: () => { if (way && state === 'off') void begin(way); }, stop: (keep) => live.current?.(keep) };
}
