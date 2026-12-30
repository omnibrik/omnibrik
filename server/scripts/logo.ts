// Файлы оформления проекта в docs/logo: node server/scripts/logo.ts
//   mark, omnibrik   знак и знак с названием, для светлого и тёмного фона
//   icon.svg         знак на тёмной подложке
//   avatar.png       картинка организации на GitHub, 500 × 500
//   card.png         картинка, которую показывают мессенджеры рядом со ссылкой на проект, 1280 × 640
// Размеры и цвета знака лежат в shared/src/logo.ts, оттуда же их берёт сама CRM.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOGO, LOGO_INKS, logoShapes } from '@crm/shared/logo';
import { drawIcon } from '../src/modules/brand-icon.ts';
import { openBrowser } from './browser.ts';

const root = resolve(import.meta.dirname, '../..');
const out = resolve(root, 'docs/logo');
/** Слово «Omnibrik» шрифтом Onest Bold, уже контурами: на чужом компьютере шрифта может не быть. Стоит справа от знака, в тех же единицах. */
const WORD = { width: 263.2, path: 'M79.49 41.78Q74.25 41.78 70.48 39.58Q66.71 37.37 64.72 33.45Q62.73 29.54 62.73 24.45Q62.73 19.26 64.77 15.32Q66.81 11.39 70.6 9.2Q74.4 7.02 79.63 7.02Q84.82 7.02 88.56 9.18Q92.31 11.34 94.35 15.23Q96.39 19.12 96.39 24.3Q96.39 29.39 94.35 33.36Q92.31 37.32 88.54 39.55Q84.77 41.78 79.49 41.78ZM79.58 35.35Q83.04 35.35 85.2 33.76Q87.36 32.18 88.35 29.68Q89.33 27.19 89.33 24.45Q89.33 22.43 88.78 20.46Q88.23 18.49 87.08 16.91Q85.92 15.32 84.05 14.39Q82.18 13.45 79.54 13.45Q76.13 13.45 73.97 15.01Q71.81 16.57 70.77 19.07Q69.74 21.57 69.74 24.4Q69.74 27.23 70.77 29.73Q71.81 32.23 73.99 33.79Q76.18 35.35 79.58 35.35ZM100.09 41.4V16.09H106.14L106.72 18.93Q107.68 17.58 108.85 16.88Q110.03 16.19 111.23 15.95Q112.43 15.71 113.44 15.71Q115.7 15.71 117.43 16.57Q119.16 17.44 120.21 19.36Q121.22 17.96 122.42 17.17Q123.62 16.38 124.97 16.04Q126.31 15.71 127.7 15.71Q130.63 15.71 132.43 16.93Q134.23 18.16 135.07 20.32Q135.92 22.48 135.92 25.36V41.4H129.19V27.14Q129.19 26.27 129.1 25.36Q129 24.45 128.64 23.63Q128.28 22.82 127.58 22.29Q126.89 21.76 125.64 21.76Q124.44 21.76 123.62 22.29Q122.81 22.82 122.32 23.7Q121.84 24.59 121.63 25.62Q121.41 26.66 121.41 27.71V41.4H114.69V27.09Q114.69 26.27 114.59 25.36Q114.5 24.45 114.16 23.63Q113.82 22.82 113.08 22.29Q112.34 21.76 111.04 21.76Q109.26 21.76 108.33 22.79Q107.39 23.82 107.1 25.24Q106.81 26.66 106.81 27.86V41.4ZM140.33 41.4V16.09H146.62L146.96 19.02Q148.02 17.72 149.39 16.98Q150.75 16.24 152.17 15.95Q153.59 15.66 154.74 15.66Q158.39 15.66 160.43 17.24Q162.47 18.83 163.36 21.49Q164.25 24.16 164.25 27.43V41.4H157.53V28.29Q157.53 27.14 157.33 25.98Q157.14 24.83 156.64 23.87Q156.13 22.91 155.22 22.34Q154.31 21.76 152.82 21.76Q150.9 21.76 149.6 22.72Q148.31 23.68 147.68 25.31Q147.06 26.95 147.06 28.91V41.4ZM168.71 41.4V16.09H175.44V41.4ZM172.08 13.55Q170.2 13.55 169.05 12.42Q167.9 11.29 167.9 9.51Q167.9 7.64 169.1 6.49Q170.3 5.34 172.12 5.34Q173.81 5.34 175.03 6.46Q176.25 7.59 176.25 9.46Q176.25 11.29 175.08 12.42Q173.9 13.55 172.08 13.55ZM194.5 41.74Q193.25 41.74 191.89 41.5Q190.52 41.26 189.2 40.56Q187.88 39.86 186.72 38.57L186.68 41.4H180.1V7.4H186.82V19.07Q188.26 17.34 190.4 16.5Q192.53 15.66 194.84 15.66Q198.58 15.66 200.99 17.36Q203.39 19.07 204.56 22Q205.74 24.93 205.74 28.72Q205.74 32.42 204.54 35.37Q203.34 38.33 200.87 40.03Q198.39 41.74 194.5 41.74ZM193.06 35.73Q195.42 35.73 196.71 34.68Q198.01 33.62 198.54 31.99Q199.06 30.35 199.06 28.58Q199.06 26.8 198.49 25.24Q197.91 23.68 196.59 22.74Q195.27 21.81 193.06 21.81Q191.05 21.81 189.63 22.79Q188.21 23.78 187.49 25.36Q186.77 26.95 186.77 28.77Q186.77 30.59 187.42 32.2Q188.07 33.81 189.46 34.77Q190.85 35.73 193.06 35.73ZM209.39 41.4V16.09H215.44L215.87 19.12Q216.83 17.68 218.03 16.93Q219.23 16.19 220.53 15.92Q221.83 15.66 223.17 15.66Q223.8 15.66 224.32 15.68Q224.85 15.71 225.09 15.71V22.19H223.51Q221.25 22.19 219.57 22.96Q217.89 23.73 217 25.36Q216.11 26.99 216.11 29.54V41.4ZM227.59 41.4V16.09H234.31V41.4ZM230.95 13.55Q229.08 13.55 227.93 12.42Q226.77 11.29 226.77 9.51Q226.77 7.64 227.97 6.49Q229.18 5.34 231 5.34Q232.68 5.34 233.91 6.46Q235.13 7.59 235.13 9.46Q235.13 11.29 233.95 12.42Q232.78 13.55 230.95 13.55ZM238.97 41.4V7.4H245.69V25.79H249.01L255.2 16.09H262.74L254.68 28.15L263.42 41.4H255.64L249.3 31.8H245.69V41.4Z' };

const svg = (width: number, body: string, name: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${LOGO.size}" role="img" aria-label="${name}">${body}</svg>\n`;
const full = (inks: readonly [string, string]) => svg(WORD.width, `${logoShapes(inks)}<path fill="${inks[0]}" d="${WORD.path}"/>`, 'Omnibrik');
const files: Record<string, string | Buffer> = {
  'mark.svg': svg(LOGO.size, logoShapes(LOGO_INKS.light), 'Omnibrik'),
  'mark-dark.svg': svg(LOGO.size, logoShapes(LOGO_INKS.dark), 'Omnibrik'),
  'omnibrik.svg': full(LOGO_INKS.light),
  'omnibrik-dark.svg': full(LOGO_INKS.dark),
  'icon.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 84" role="img" aria-label="Omnibrik"><rect fill="#1a1d1b" width="84" height="84" rx="19"/><g transform="translate(18 18)">${logoShapes(LOGO_INKS.tile)}</g></svg>\n`,
  'avatar.png': drawIcon(500, { picture: null, own: false, color: null, safe: false }),
};

const font = readFileSync(resolve(root, 'node_modules/@fontsource-variable/onest/files/onest-latin-wght-normal.woff2')).toString('base64');
const card = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Onest; font-weight: 100 900; src: url(data:font/woff2;base64,${font}); }
body { position: relative; width: 1280px; height: 640px; margin: 0; overflow: hidden; background: #111312; color: #edefeb; font-family: Onest; }
main { position: absolute; inset: 0 auto 0 72px; display: grid; align-content: center; width: 500px; }
svg { width: 272px; height: auto; }
h1 { margin: 56px 0 0; font-size: 56px; font-weight: 600; line-height: 1.08; letter-spacing: -0.02em; }
p { margin: 24px 0 0; color: #b3bab4; font-size: 25px; line-height: 1.4; }
img { position: absolute; top: 72px; left: 640px; width: 1000px; border-radius: 16px; }
</style><main>${full(LOGO_INKS.dark)}<h1>Build the CRM your company needs</h1><p>Tables, processes, roles and finance from the same parts. Your own server, AI agents over MCP.</p></main><img src="${pathToFileURL(resolve(root, 'docs/img/en-builder.png')).href}" alt="">`;

mkdirSync(out, { recursive: true });
// Страница на минуту ложится рядом с файлами: картинку с диска показывает только страница с диска.
const page = resolve(out, 'card.html');
writeFileSync(page, card);
const browser = await openBrowser({ scale: 1 });
try {
  const p = await browser.page({ width: 1280, height: 640 });
  await p.go(pathToFileURL(page).href);
  files['card.png'] = await p.shot();
} finally {
  await browser.close();
  rmSync(page);
}
for (const [name, body] of Object.entries(files)) writeFileSync(resolve(out, name), body);
console.log(`Готово: docs/logo, файлов ${Object.keys(files).length}`);
