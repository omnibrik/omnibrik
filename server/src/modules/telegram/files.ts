// Файлы, которые прислали боту.
import { Readable } from 'node:stream';
import { tr } from '@crm/shared/i18n';
import type { Sql } from '../../db.ts';
import { storeFile } from '../bases/files.ts';
import { tokenOf, type Bot } from './bots.ts';
import { MAX_IN, openFile, TelegramError, type TgMessage } from './net.ts';

/** Файл этого сообщения. У фото берём самый большой размер. */
export function fileOf(m: TgMessage): { id: string; size: number; name: string; mime: string } | null {
  const photo = m.photo?.toSorted((a, b) => b.width - a.width)[0];
  if (photo) return { id: photo.file_id, size: photo.file_size ?? 0, name: tr('Фото.jpg'), mime: 'image/jpeg' };
  const f = m.document ?? m.video ?? m.video_note ?? m.audio ?? m.voice;
  if (!f) return null;
  const film = m.video ?? m.video_note;
  const name = f.file_name || (film ? tr('Видео.mp4') : m.voice ? tr('Голосовое.ogg') : m.audio ? tr('Аудио.mp3') : tr('Файл'));
  return { id: f.file_id, size: f.file_size ?? 0, name, mime: f.mime_type ?? (film ? 'video/mp4' : m.voice ? 'audio/ogg' : m.audio ? 'audio/mpeg' : 'application/octet-stream') };
}
/** Место, которым поделился клиент: ссылка на открытую карту. */
export const mapLink = (p: { latitude: number; longitude: number }): string => `https://www.openstreetmap.org/?mlat=${p.latitude}&mlon=${p.longitude}#map=16/${p.latitude}/${p.longitude}`;
/** Размер в сообщении назвал отправитель, поэтому он считается и по ходу скачивания. */
async function* limited(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  let size = 0;
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > MAX_IN) throw new TelegramError(tr('Файл слишком большой'));
    yield part;
  }
}
/** Скачивает и сохраняет. Файл, который никуда не прикрепят, через сутки уберёт общая уборка. */
export async function keepFile(sql: Sql, bot: Bot, m: TgMessage, userId: string | null): Promise<{ id: string; name: string } | { problem: string }> {
  const f = fileOf(m);
  if (!f) return { problem: tr('Файла в сообщении нет.') };
  if (f.size > MAX_IN) return { problem: tr('Файл «{name}» больше {n} МБ, бот такой не скачает.', { name: f.name, n: MAX_IN / 1024 / 1024 }) };
  try {
    const { id, name } = await storeFile(sql, { name: f.name, mime: f.mime, body: Readable.from(limited(await openFile(tokenOf(bot), f.id))) }, userId);
    return { id, name };
  } catch (e) {
    // Обрыв посреди скачивания приходит обычной ошибкой, и в ней бывает адрес с токеном.
    console.error(tr('Файл из Телеграма:'), e instanceof TelegramError ? e.message : tr('не сохранился'));
    return { problem: tr('Файл «{name}» скачать не получилось. Пришлите его ещё раз.', { name: f.name }) };
  }
}
