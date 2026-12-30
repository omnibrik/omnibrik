// Файлы, которые нужны документу: картинки листа и готовый файл Word.
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import type { Db } from '../../db.ts';
import { filesDir } from '../bases/files.ts';
import { PaperError, type Picture, type Sheet } from './sheet.ts';

export const MAX_WORD = 20 * 1024 * 1024;
const MAX_PICTURE = 15 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;

export async function loadFile(db: Db, id: string, max: number): Promise<{ name: string; data: Buffer }> {
  const [f] = await db<{ name: string; path: string }[]>`select name, path from files where id = ${id}`;
  const full = f && resolve(filesDir(), f.path);
  const info = full && (await stat(full).catch(() => null));
  if (!info) throw new PaperError(tr('Файла, который нужен документу, больше нет. Загрузите его в шаблон заново'));
  if (info.size > max) throw new PaperError(tr('Файл «{name}» больше {n} МБ, для документа это слишком много', { name: f.name, n: max / 1024 / 1024 }));
  return { name: f.name, data: await readFile(full) };
}
/** Размер картинки из её начала. Тип определяем по содержимому: названию файла верить нельзя. */
export function readPicture(data: Buffer): Picture | null {
  if (data.length > 24 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'png', data, width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data[0] !== 0xff || data[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < data.length; ) {
    if (data[at] !== 0xff) return null;
    const kind = data[at + 1];
    // SOF: размеры кадра. C4, C8 и CC это таблицы, а не кадр.
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return { type: 'jpg', data, width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) };
    at += kind === 0xff ? 1 : 2 + data.readUInt16BE(at + 2);
  }
  return null;
}
export async function logoId(db: Db): Promise<string | null> {
  const [s] = await db<{ id: string | null }[]>`select value->>'logoId' as id from settings where key = 'brand'`;
  return s?.id ?? null;
}
export async function loadPictures(db: Db, sheet: Sheet): Promise<Record<string, Picture>> {
  const out: Record<string, Picture> = {};
  for (const b of sheet.blocks) {
    if (b.kind !== 'image' || out[b.file]) continue;
    const id = b.file === 'logo' ? await logoId(db) : b.file;
    // Логотипа ещё нет: документ выйдет без него, конструктор об этом предупредит.
    if (!id) continue;
    const { name, data } = await loadFile(db, id, MAX_PICTURE);
    const p = readPicture(data);
    if (!p || !p.width || !p.height) throw new PaperError(tr('Файл «{name}» нельзя вставить как картинку: подходят PNG и JPEG', { name }));
    if (p.width * p.height > MAX_PIXELS) throw new PaperError(tr('Картинка «{name}» слишком большая. Уменьшите её до 6000 точек по длинной стороне', { name }));
    out[b.file] = p;
  }
  return out;
}
