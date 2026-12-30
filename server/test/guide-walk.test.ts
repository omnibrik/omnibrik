// Чего гайд обещает новичку: заявка находится по номеру в том виде, в каком он написан на экране, а страницы не падают на ходу.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { end, hire, ok, openProcess, publish, role, start, starter, task, testApp, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let lena: Person;
let stranger: Person;
let no = 0;
before(async () => {
  t = await testApp();
  const front = await role(t, 'Приёмщица');
  await role(t, 'Гость');
  const repair = await publish(t, 'Чинить велосипед', await t.id('process_kinds', 'sales'), { steps: [task('s', starter, 'чинит'), end('e', 'Готово')] });
  await openProcess(t, front, repair, { start: true, watch: 'own' });
  lena = await hire(t, 'Лена Приёмная', ['Приёмщица']);
  stranger = await hire(t, 'Пётр Посторонний', ['Гость']);
  const id = await start(lena, repair);
  no = (await ok(lena.get(`/requests/${id}`))).no;
});
after(() => t.close());

const found = async (who: Person, q: string): Promise<string[]> =>
  ((await ok(who.get(`/search?q=${encodeURIComponent(q)}`))) as { kind: string; items: { title: string }[] }[]).filter((g) => g.kind === 'requests').flatMap((g) => g.items.map((x) => x.title));

test('заявка находится по номеру, как бы его ни написали', async () => {
  for (const q of [`${no}`, `№${no}`, `№ ${no}`, `#${no}`, `# ${no}`, `№ ${no}.`]) assert.deepEqual(await found(lena, q), [`№ ${no}. Чинить велосипед`], q);
  assert.deepEqual(await found(lena, `№ ${no + 1}`), [], 'чужой номер ничего не находит');
  assert.deepEqual(await found(stranger, `№ ${no}`), [], 'кому заявка не открыта, тот её не найдёт и по номеру');
});

test('на страницах нет хуков, которые вызываются не каждый раз: React роняет такую страницу', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
  const src = resolve(import.meta.dirname, '../../web/src');
  const wrong = files(src).flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((line, i) => {
    const bare = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\/\/.*$/g, "''");
    const at = bare.search(/\buse[A-Z]\w*\(/);
    const before = bare.slice(0, at);
    return at > 0 && /&&|\|\||\?\?|\?(?![.:])/.test(before.slice(before.lastIndexOf(';') + 1)) && !before.includes('=>') ? [`${f.slice(src.length + 1)}:${i + 1} ${line.trim().slice(0, 90)}`] : [];
  }));
  assert.deepEqual(wrong, []);
});
