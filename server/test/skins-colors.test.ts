// Темы оформления: текст читается в каждой, светлой и тёмной, с любым цветом выделения. Считает по самим файлам стилей.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { COLORS } from '@crm/shared/directory';
import { SKIN_IDS, skinFor } from '@crm/shared/skins';

const web = resolve(import.meta.dirname, '../../web/src');
const text = (path: string) => readFileSync(resolve(web, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
type Vars = Record<string, string>;
type Rgb = [number, number, number];
/** Переменные из блока с таким именем: только те, что стоят в начале файла темы, а не внутри страниц. */
function block(css: string, selector: string): Vars {
  const out: Vars = {};
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (sel.split(',').some((x) => x.trim() === selector)) for (const [, k, v] of body.matchAll(/(--[\w-]+):\s*([^;]+)/g)) out[k] = v.trim();
  return out;
}
const base = text('styles.css');
const skinFile = (id: string) => (id === 'classic' ? '' : text(`skins/${id}.css`));
const varsOf = (id: string, dark: boolean): Vars => ({
  ...block(base, ':root'), ...block(skinFile(id), `[data-skin='${id}']`),
  ...(dark ? { ...block(base, ":root[data-theme='dark']"), ...block(skinFile(id), `[data-skin='${id}'][data-theme='dark']`) } : {}),
});
/** Скобки внутри скобок: color-mix(in srgb, var(--a) 13%, var(--b)). */
function parts(s: string): string[] {
  const out = [''];
  let deep = 0;
  for (const c of s) {
    if (c === '(') deep++;
    if (c === ')') deep--;
    if (c === ',' && !deep) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((x) => x.trim());
}
function color(value: string, vars: Vars): Rgb {
  const v = value.trim();
  if (v === 'white') return [255, 255, 255];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v)?.[1];
  if (hex) return (hex.length === 3 ? [...hex].map((x) => x + x) : hex.match(/../g)!).map((x) => parseInt(x, 16)) as Rgb;
  const name = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
  if (name) {
    assert.ok(vars[name], `нет переменной ${name}`);
    return color(vars[name], vars);
  }
  const mix = /^color-mix\((.*)\)$/s.exec(v)?.[1];
  assert.ok(mix, `цвет не разобран: ${v}`);
  const [space, a, b] = parts(mix);
  assert.equal(space, 'in srgb', v);
  const [, one, share] = /^(.*?)\s+([\d.]+)%$/s.exec(a)!;
  const [x, y, p] = [color(one, vars), color(b, vars), Number(share) / 100];
  return x.map((n, i) => n * p + y[i] * (1 - p)) as Rgb;
}
const light = (c: Rgb): number => c.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a: Rgb, b: Rgb): number => {
  const [x, y] = [light(a), light(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

/** Что на чём написано. */
const PAIRS: [string, string][] = [
  ...['--ink', '--ink-2', '--ink-3'].flatMap((x) => ['--surface', '--bg', '--sunken'].map((y): [string, string] => [x, y])),
  ...['--surface', '--bg', '--accent-soft'].map((y): [string, string] => ['--accent', y]), ['--ink', '--accent-soft'],
  ['--pri-ink', '--pri'], ['--cur-ink', '--cur'], ['--mark-ink', '--mark'], ['--surface', '--ink'], ['--surface', '--danger'], ['--surface', '--accent'],
  ...['danger', 'warn', 'ok'].flatMap((x): [string, string][] => [[`--${x}`, '--surface'], [`--${x}`, `--${x}-soft`]]),
  ...COLORS.map((c): [string, string] => [`--c-${c}`, '--surface']),
];

test('тема и её файл: у каждой есть файл, лишних файлов нет', () => {
  assert.deepEqual(readdirSync(resolve(web, 'skins')).filter((x) => x.endsWith('.css')).map((x) => x.slice(0, -4)).sort(), SKIN_IDS.filter((x) => x !== 'classic').sort());
  const index = readFileSync(resolve(web, 'skins/index.ts'), 'utf8');
  for (const id of SKIN_IDS) if (id !== 'classic') assert.ok(existsSync(resolve(web, `skins/${id}.css`)) && index.includes(`./${id}.css`), id);
});

test('текст читается в каждой теме: контраст не ниже 4,5', () => {
  const bad: string[] = [];
  for (const id of SKIN_IDS) for (const dark of [false, true]) for (const own of [null, ...COLORS]) {
    const vars = varsOf(id, dark);
    // Цвет выделения компании или свой ставится поверх темы, см. web/src/app/theme.ts.
    if (own) vars['--accent'] = `var(--c-${own})`;
    const say = (what: string, a: Rgb, b: Rgb, least = 4.5) => { const r = ratio(a, b); if (r < least) bad.push(`${id}${dark ? ', тёмная' : ''}${own ? `, ${own}` : ''}: ${what} ${r.toFixed(2)}`); };
    for (const [a, b] of own ? PAIRS.filter((x) => x.join().includes('--accent') || x.join().includes('--mark') || x.join().includes('--pri') || x.join().includes('--cur')) : PAIRS) {
      // Мягкий фон выделения у своего цвета свой, его считает тот же код.
      if (own && b === '--accent-soft') continue;
      say(`${a} на ${b}`, color(`var(${a})`, vars), color(`var(${b})`, vars));
    }
    if (!own) for (const c of COLORS) say(`метка ${c}`, color(`color-mix(in srgb, var(--c-${c}) 85%, var(--ink))`, vars), color(`color-mix(in srgb, var(--c-${c}) 13%, var(--surface))`, vars));
  }
  assert.deepEqual(bad, []);
});

// Как видят люди с нарушением цветного зрения: протанопия и дейтеранопия, по Viénot (1999).
const EYES: (((c: Rgb) => Rgb))[] = [
  (c) => c, ([r, g, b]) => [0.11238 * r + 0.88762 * g, 0.11238 * r + 0.88762 * g, 0.00401 * (r - g) + b], ([r, g, b]) => [0.29275 * r + 0.70725 * g, 0.29275 * r + 0.70725 * g, 0.02234 * (g - r) + b],
];
const oklab = ([r, g, b]: Rgb): Rgb => {
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map((x) => Math.cbrt(Math.max(0, x)));
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const linear = (c: Rgb): Rgb => c.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)) as Rgb;
/** Разница цветов для того глаза, которому она видна хуже всего. */
const apart = (a: Rgb, b: Rgb): number => Math.min(...EYES.map((eye) => { const [x, y] = [a, b].map((c) => oklab(eye(linear(c)))); return 100 * Math.hypot(...x.map((n, i) => n - y[i])); }));

test('ряды графика не путаются: соседние различит и человек с нарушением цветного зрения', () => {
  const bad: string[] = [];
  for (const id of SKIN_IDS) for (const dark of [false, true]) {
    const vars = varsOf(id, dark);
    const series = ['--viz', '--v2', '--v3', '--v4', '--v5', '--v6'].map((x) => color(`var(${x})`, vars));
    series.slice(1).forEach((c, i) => { const d = apart(series[i], c); if (d < 18) bad.push(`${id}${dark ? ', тёмная' : ''}: ${i + 1} и ${i + 2} ряд, разница ${d.toFixed(0)}`); });
    // Свой цвет выделения первый ряд не меняет: иначе он совпал бы с одним из остальных.
    for (const own of COLORS) assert.deepEqual(color('var(--viz)', { ...vars, '--accent': `var(--c-${own})`, '--pri': `var(--c-${own})` }), series[0], `${id}: ${own}`);
  }
  assert.deepEqual(bad, []);
});

test('какая тема действует: своя, пока её разрешают, иначе тема компании', () => {
  const company = { skin: 'ruby', skins: ['classic', 'neon'] } as const;
  const of = (own: Parameters<typeof skinFor>[1]) => skinFor({ skin: company.skin, skins: [...company.skins] }, own);
  assert.deepEqual([of(null), of(undefined), of('neon'), of('ruby'), of('indigo')], ['ruby', 'ruby', 'neon', 'ruby', 'ruby']);
});
