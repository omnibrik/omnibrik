// Отдельный лист с отметкой о согласии. Сам документ после ответа клиента не меняется ни на байт.
import { tr, trIn } from '@crm/shared/i18n';
import { inLang } from '../../core/lang.ts';
import type { Db } from '../../db.ts';
import { zoned } from '../engine/time.ts';
import { companyName, contactText, type ConsentRecord } from './consent.ts';
import type { DocRecord } from './make.ts';
import { dayText } from './reader.ts';
import type { Para, Sheet, SheetBlock } from './sheet.ts';

export async function consentSheet(db: Db, c: ConsentRecord, d: DocRecord, timezone: string): Promise<Sheet> {
  const t = (text: string, params?: Record<string, string | number>) => trIn(d.lang, text, params);
  const at = (x: Date) => {
    const z = zoned(x, timezone);
    const s = Math.floor(z.minutes * 60);
    const part = (n: number) => String(n).padStart(2, '0');
    return `${dayText(z.date, d.lang, true)}, ${part(Math.floor(s / 3600))}:${part(Math.floor(s / 60) % 60)}:${part(s % 60)} (${timezone})`;
  };
  const contact = await inLang(d.lang, () => contactText(db, c, true));
  const way = { email: t(tr('письмом на почту')), sms: t(tr('по SMS')), chat: t(tr('в чат')) }[c.way];
  const rows: [string, string][] = [
    [t(tr('Документ')), d.title], ...(d.number ? [[t(tr('Номер')), d.number] as [string, string]] : []), [t(tr('Версия документа')), String(d.edition)], [t(tr('Компания')), await companyName(db, d)],
    [t(tr('Контакт')), contact], [t(tr('Как пришёл код')), way], [t(tr('Когда дано согласие')), at(c.answered_at!)], [t(tr('Адрес устройства (IP)')), c.ip ?? ''], [t(tr('Программа⟨у клиента⟩')), c.agent ?? ''], [t(tr('Отпечаток файла (SHA-256)')), c.hash.toString('hex').replace(/(.{8})(?=.)/g, '$1 ')],
  ];
  const text = (...lines: string[]): SheetBlock => ({ kind: 'text', align: 'left', size: 10, paras: lines.map((x): Para => ({ spans: [{ text: x }] })) });
  return {
    title: t(tr('Согласие: {title}'), { title: d.title }), lang: d.lang, size: 10, page: { width: 210, height: 297, margin: 20 }, header: { paras: [], align: 'left' }, footer: { paras: [], align: 'left' },
    blocks: [
      { kind: 'text', head: 1, align: 'left', size: 10, paras: [{ spans: [{ text: t(tr('Отметка о согласии с документом')) }] }] },
      text(t(tr('Человек открыл документ по личной ссылке, ввёл одноразовый код, который пришёл на указанный контакт, и нажал «Согласен».'))),
      { kind: 'table', columns: [{ title: t(tr('Что')), align: 'left', width: 32 }, { title: t(tr('Значение')), align: 'left', width: 68 }], rows: rows.filter(([, v]) => v), total: null },
      text(
        t(tr('Это простое подтверждение, а не усиленная электронная подпись. Достаточно ли его, зависит от договора между сторонами и законов страны.')),
        t(tr('Отпечаток показывает, что файл не меняли: у того же файла он всегда одинаковый, а любая правка меняет его целиком.')),
      ),
    ],
  };
}
