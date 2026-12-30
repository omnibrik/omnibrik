// QR и штрихкоды.
import bwipjs from 'bwip-js/node';
import { tr } from '@crm/shared/i18n';
import { isEan } from '@crm/shared/papers';
import { PaperError, type SheetBlock } from './sheet.ts';

type Code = Extract<SheetBlock, { kind: 'code' }>;
function options(b: Code): { bcid: string; text: string; includetext?: boolean; textxalign?: 'center'; height?: number } {
  const text = b.text.trim();
  const fail = (why: string) => new PaperError(tr(why, { text: text.length > 40 ? `${text.slice(0, 40)}…` : text }));
  if (b.type === 'qr') {
    // Столько букв кириллицы помещается в самый большой QR с обычной защитой от повреждений.
    if (Buffer.byteLength(text) > 2300) throw fail(tr('Текст для QR-кода слишком длинный: «{text}»'));
    return { bcid: 'qrcode', text };
  }
  if (b.type === 'ean13') {
    if (!isEan(text)) throw fail(tr('Из «{text}» нельзя сделать штрихкод EAN-13: нужны 12 или 13 цифр, и последняя из 13 проверочная'));
    return { bcid: 'ean13', text: text.replace(/[\s-]/g, ''), includetext: true, height: 18 };
  }
  if (!/^[\x20-\x7e]{1,80}$/.test(text)) throw fail(tr('Из «{text}» нельзя сделать штрихкод Code 128: подходят только латинские буквы, цифры и знаки, до 80'));
  return { bcid: 'code128', text, includetext: true, textxalign: 'center', height: 14 };
}
export const codeSvg = (b: Code): string => bwipjs.toSVG(options(b));
export async function codePng(b: Code): Promise<{ data: Buffer; width: number; height: number }> {
  const data = await bwipjs.toBuffer({ ...options(b), scale: b.type === 'qr' ? 8 : 5, backgroundcolor: 'FFFFFF' });
  return { data, width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}
