// Форматы документа. Документ, созданный любой прошлой версией, обязан читаться всегда.
import { CONFIG_VERSION, isObj, type ConfigDoc, type Obj } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { CONFIG_STEPS } from '@crm/shared/upgrade/formats';
import { bad } from '../../core/errors.ts';

/**
 * Переходы между соседними форматами: UPGRADES[1] превращает документ версии 1 в версию 2.
 * Функцию, вошедшую в выпуск, не меняют. Новое необязательное свойство номера не меняет, для него хватает .default() в схеме раздела.
 */
export const UPGRADES: Record<number, (doc: Obj) => Obj> = CONFIG_STEPS;

export function upgradeDoc(input: unknown, to = CONFIG_VERSION, steps = UPGRADES): ConfigDoc {
  if (!isObj(input) || !isObj(input.parts)) throw bad('Это не документ настройки: в нём нет разделов');
  const from = input.version;
  if (typeof from !== 'number' || !Number.isInteger(from) || from < 1) throw bad('У документа не указана версия формата');
  if (from > to) throw bad(tr('Документ создан более новой версией системы (формат {from}, здесь {to}). Сначала обновите систему', { from, to }));
  let doc: Obj = input;
  for (let v = from; v < to; v++) {
    if (!steps[v]) throw new Error(`Нет перехода документа настройки с версии ${v}`);
    doc = { ...steps[v](doc), version: v + 1 };
  }
  const { remove } = doc;
  if (remove !== undefined && !(Array.isArray(remove) && remove.every((x) => typeof x === 'string'))) throw bad('Список удаляемого записан неверно: нужны адреса объектов');
  readExamples(doc.examples);
  return doc as unknown as ConfigDoc;
}

/** Что прислали под именем examples: { ключ базы: [{ ключ поля: значение }] }. */
export function readExamples(v: unknown): Record<string, Obj[]> | undefined {
  if (v === undefined) return undefined;
  const fine = isObj(v) && Object.values(v).every((rows) => Array.isArray(rows) && rows.length <= 200 && rows.every(isObj));
  if (!fine) throw bad('Примеры записаны неверно: нужно { база: [{ поле: значение }] }, до 200 строк на базу');
  return v as Record<string, Obj[]>;
}
