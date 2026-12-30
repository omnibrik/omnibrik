// Готовый файл или папка встаёт на своё место. В Windows это не выходит, пока прежний файл кто-то читает или новый проверяет антивирус: пробуем ещё, обычно это доли секунды.
import { rename } from 'node:fs/promises';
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
