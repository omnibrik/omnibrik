// PDF без сети и чужих файлов: шрифт лежит в пакете, остальное закрыто.
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import pdfmake from 'pdfmake';
import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { habits } from '@crm/shared/habits';

const FONTS = join(dirname(createRequire(import.meta.url).resolve('pdfmake/package.json')), 'fonts', 'Roboto');
const font = (name: string) => join(FONTS, `Roboto-${name}.ttf`);
/** Шрифт системы: в нём есть знаки большинства валют. */
export const ONEST = fileURLToPath(new URL('../../fonts', import.meta.url));
const onest = (name: string) => join(ONEST, `Onest-${name}.ttf`);
export const FONT_FILES = { Onest: onest('Regular'), Roboto: font('Regular') };
pdfmake.addFonts({
  Roboto: { normal: font('Regular'), bold: font('Medium'), italics: font('Italic'), bolditalics: font('MediumItalic') },
  Onest: { normal: onest('Regular'), bold: onest('Bold'), italics: onest('Italic'), bolditalics: onest('BoldItalic') },
});
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((path) => [FONTS, ONEST].some((dir) => resolve(path).startsWith(dir + sep)));

/** В Roboto нет знаков многих валют, поэтому валюту этим шрифтом пишут кодом: GEL. */
export const makePdf = (doc: TDocumentDefinitions): Promise<Buffer> => pdfmake.createPdf({ defaultStyle: { font: 'Roboto', fontSize: 10, lineHeight: 1.15 }, pageSize: habits().paper === 'Letter' ? 'LETTER' : 'A4', pageMargins: [40, 40, 40, 40], ...doc }).getBuffer();
