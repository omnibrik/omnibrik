// Небрежная жизнь на экране: два нажатия подряд и подписи, которые можно прочитать в обеих темах.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { presses } from '../../web/src/app/twice.ts';

const later = () => {
  let ok!: (x: string) => void;
  const reply = new Promise<string>((r) => (ok = r));
  return { reply, ok };
};

test('два одинаковых нажатия подряд уходят одним запросом, и сообщение о нём одно', async () => {
  const p = presses<{ amount: string }, string>();
  const wait = later();
  let runs = 0;
  const run = () => (runs++, wait.reply);
  const a = p.send({ amount: '100' }, run);
  const b = p.send({ amount: '100' }, run);
  wait.ok('заявка 1');
  assert.deepEqual([await a, await b, runs], ['заявка 1', 'заявка 1', 1]);
  assert.deepEqual([p.answered({ amount: '100' }), p.answered({ amount: '100' })], [false, true]);
  // Ответ пришёл: то же самое ещё раз человек делает уже нарочно.
  await p.send({ amount: '100' }, run);
  assert.equal(runs, 2);
});

test('разные действия не склеиваются: другая сумма, включил и выключил, файл', async () => {
  const p = presses<unknown, string>();
  const sent: unknown[] = [];
  const run = (v: unknown) => (sent.push(v), later().reply);
  for (const v of [{ amount: '100' }, { amount: '200' }]) void p.send(v, run);
  for (const v of [true, false, true]) void p.send(v, run);
  assert.equal(sent.length, 5);
  const file = { file: new Blob(['а']) };
  void p.send(file, run);
  void p.send(file, run);
  assert.equal(sent.length, 7);
  assert.equal(p.answered(file), true);
});

test('после ошибки то же действие можно повторить', async () => {
  const p = presses<void, string>();
  let runs = 0;
  const run = () => (runs++, runs === 1 ? Promise.reject(new Error('нет связи')) : Promise.resolve('готово'));
  await assert.rejects(p.send(undefined, run));
  assert.equal(p.answered(undefined), true);
  assert.equal(await p.send(undefined, run), 'готово');
});

test('подпись цветной метки читается на своей подложке в обеих темах', () => {
  const css = readFileSync(new URL('../../web/src/styles.css', import.meta.url), 'utf8');
  const theme = (start: string) => {
    const from = css.indexOf(start);
    return new Map([...css.slice(from, css.indexOf('\n}', from)).matchAll(/--([\w-]+): #([0-9a-f]{6})/g)].map((m) => [m[1], [0, 2, 4].map((i) => parseInt(m[2].slice(i, i + 2), 16))]));
  };
  const [share, ink] = [...(/\.pill \{[^}]*\}/.exec(css)?.[0] ?? '').matchAll(/var\(--role\) (\d+)%/g)].map((m) => Number(m[1]) / 100);
  assert.ok(share && ink, 'цвета метки считаются иначе: поправьте этот тест');
  const mix = (a: number[], b: number[], part: number) => a.map((x, i) => x * part + b[i] * (1 - part));
  const light = (c: number[]) => c.map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
  const bad: string[] = [];
  for (const [name, start] of [['светлая', ':root {'], ['тёмная', ":root[data-theme='dark'] {"]]) {
    const t = theme(start);
    for (const [key, role] of t) {
      if (!key.startsWith('c-')) continue;
      for (const ground of ['surface', 'bg']) {
        const [a, b] = [light(mix(role, t.get('ink')!, ink)), light(mix(role, t.get(ground)!, share))].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < 4.5) bad.push(`${name} ${key} на ${ground}: ${ratio.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
