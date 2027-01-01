// Готовый файл или папка встаёт на своё место. В Windows это не выходит, пока прежний файл кто-то читает или новый проверяет антивирус: пробуем ещё, обычно это доли секунды.
import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

export async function swap(from: string, to: string): Promise<void> {
  for (let left = process.platform === 'win32' ? 60 : 0; ; left--) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (left <= 0 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await sleep(50);
    }
  }
}
/**
 * Файл появляется целиком или не появляется. Имя временного случайное и новое: писать могут сразу двое, и в одном общем файле их слова перемешались бы, а в чужой папке по известному имени заранее подложили бы ссылку.
 * own: кому его отдать, пока он ещё не на месте.
 */
export async function putFile(path: string, text: string | Buffer, mode = 0o640, own?: (temp: string) => Promise<void>): Promise<void> {
  const temp = `${path}.${randomUUID().slice(0, 8)}`;
  try {
    await writeFile(temp, text, { flag: 'wx', mode });
    await own?.(temp);
    await swap(temp, path);
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
}
