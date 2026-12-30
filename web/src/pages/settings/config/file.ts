import type { ConfigDoc } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';

/** Сохраняет документ файлом. */
export function download(doc: ConfigDoc, name: string): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'crm'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function readFile(file: File): Promise<ConfigDoc> {
  if (file.size > 4 * 1024 * 1024) throw new Error(tr('Файл больше 4 МБ. Настройка столько не занимает, проверьте, тот ли это файл'));
  try {
    const doc = JSON.parse(await file.text());
    if (doc && typeof doc === 'object' && doc.parts) return doc;
  } catch {
    // Сообщение ниже подходит обоим случаям.
  }
  throw new Error(tr('Это не файл настройки. Нужен файл .json, выгруженный отсюда'));
}
