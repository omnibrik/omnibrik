// Какая тема стоит на экране: у сотрудника, на входе, у клиента и на чужом сайте. Без браузера, по самим функциям сайта.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COLORS } from '@crm/shared/directory';
import { SKIN_IDS, type SkinId } from '@crm/shared/skins';
import { colorsOf, darkIn, keepLook, lookFor, placeOf, readKept } from '../../web/src/app/look.ts';

const brand = { look: { skin: 'ruby' as SkinId, skins: ['classic', 'neon'] as SkinId[] }, clientSkin: 'classic' as SkinId, color: null as string | null };

test('чья это страница: сотрудника, человека снаружи или чужого сайта', () => {
  assert.deepEqual(['/', '/me/profile', '/portals', '/authorize', '/exports', '/settings/portal'].map(placeOf), Array(6).fill('inside'));
  assert.deepEqual(['/portal', '/portal/documents', '/x/abc', '/start/abc', '/agree/abc', '/unsubscribe/abc'].map(placeOf), Array(6).fill('outside'));
  assert.deepEqual(['/embed/chat', '/embed/form/abc'].map(placeOf), ['embed', 'embed']);
});

test('своя тема и свой цвет важнее компании, запрещённая тема не действует', () => {
  assert.deepEqual(lookFor('inside', brand, { skin: 'neon', color: 'teal' }), { skin: 'neon', color: 'teal' });
  assert.deepEqual(lookFor('inside', brand, { skin: 'indigo', color: null }), { skin: 'ruby', color: null });
  assert.deepEqual(lookFor('inside', { ...brand, color: 'gold' }, { skin: null, color: null }), { skin: 'ruby', color: 'gold' });
  assert.deepEqual(lookFor('inside', { ...brand, color: 'gold' }, { skin: 'classic', color: 'red' }), { skin: 'classic', color: 'red' });
  assert.equal(lookFor('inside', { ...brand, color: 'сиреневый' }).color, null, 'незнакомый цвет');
});

test('вход, клиенты и чужой сайт личной темы не видят', () => {
  const own = { skin: 'neon', color: 'red' } as const;
  const company = { ...brand, color: 'gold' };
  assert.deepEqual(lookFor('inside', company, null), { skin: 'ruby', color: 'gold' });
  assert.deepEqual(lookFor('outside', company, own), { skin: 'classic', color: 'gold' });
  assert.deepEqual(lookFor('outside', { ...company, clientSkin: 'ruby' }, own), { skin: 'ruby', color: 'gold' });
  assert.deepEqual(lookFor('embed', { ...company, clientSkin: 'ruby' }, own), { skin: 'classic', color: 'gold' });
});

test('светлая или тёмная: выбор устройства действует только у сотрудника', () => {
  assert.deepEqual([darkIn('inside', 'dark', false), darkIn('inside', 'light', true), darkIn('inside', null, true), darkIn('inside', null, false)], [true, false, true, false]);
  assert.deepEqual([darkIn('outside', 'dark', false), darkIn('outside', 'light', true)], [false, true]);
  assert.deepEqual([darkIn('embed', 'dark', true), darkIn('embed', null, true, 'auto'), darkIn('embed', null, false, 'auto'), darkIn('embed', null, false, 'dark')], [false, true, false, true]);
});

test('память о прошлом разе: места не мешают друг другу, мусор читается как пустое', () => {
  const first = keepLook(null, 'inside', { skin: 'neon', color: 'teal' });
  const both = keepLook(first, 'outside', { skin: 'ruby', color: null });
  assert.deepEqual(readKept(both), { inside: { skin: 'neon', color: 'teal' }, outside: { skin: 'ruby', color: null } });
  for (const junk of [null, '', '{', 'null', '5', '"neon"', '[]', '{"inside":5}', '{"inside":null}', '{"inside":{"skin":"исчезла"}}', '{"inside":{"skin":["neon"]}}']) assert.deepEqual(readKept(junk), {}, String(junk));
  assert.deepEqual(readKept('{"inside":{"skin":"neon","color":"url(//x)"},"embed":{"skin":"ruby"}}'), { inside: { skin: 'neon', color: null } });
  // Испорченное чинится первой же записью.
  assert.deepEqual(readKept(keepLook('{', 'inside', { skin: 'cards', color: null })), { inside: { skin: 'cards', color: null } });
});

test('«Классика»: свой цвет ставит только --accent, как и раньше', () => {
  assert.deepEqual(colorsOf({ skin: 'classic', color: 'teal' }, false), { '--accent': 'var(--c-teal)', '--accent-soft': null });
  for (const skin of SKIN_IDS) assert.deepEqual(colorsOf({ skin, color: null }, true), { '--accent': null, '--accent-soft': null }, skin);
});

test('мягкий фон своего цвета: на нём читаются и сам цвет, и обычный текст', () => {
  const css = (path: string) => readFileSync(new URL(`../../web/src/${path}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const vars = (text: string, selector: string) => Object.fromEntries([...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, s]) => s.split(',').some((x) => x.trim() === selector)).flatMap(([, , body]) => [...body.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(([, k, v]) => [k, v] as const)));
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const light = (c: number[]) => c.map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a: number[], b: number[]) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const bad: string[] = [];
  for (const skin of SKIN_IDS.filter((x) => x !== 'classic')) for (const dark of [false, true]) {
    const [base, own] = [css('styles.css'), css(`skins/${skin}.css`)];
    const v = { ...vars(base, ':root'), ...vars(own, `[data-skin='${skin}']`), ...(dark ? { ...vars(base, ":root[data-theme='dark']"), ...vars(own, `[data-skin='${skin}'][data-theme='dark']`) } : {}) };
    for (const color of COLORS) {
      const share = Number(/var\(--accent\) (\d+)%, var\(--surface\)/.exec(colorsOf({ skin, color }, dark)['--accent-soft']!)![1]) / 100;
      const [accent, surface] = [rgb(v[`--c-${color}`]), rgb(v['--surface'])];
      const soft = accent.map((x, i) => x * share + surface[i] * (1 - share));
      for (const [name, on] of [['сам цвет', accent], ['текст', rgb(v['--ink'])]] as const) if (ratio(on, soft) < 4.5) bad.push(`${skin}${dark ? ', тёмная' : ''}, ${color}: ${name} ${ratio(on, soft).toFixed(2)}`);
    }
  }
  assert.deepEqual(bad, []);
});
