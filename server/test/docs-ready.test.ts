// Страница справки со списком готовых бизнесов и процессов совпадает с каталогом.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { langFrom } from '@crm/shared/i18n';
import { readyFile, readyPage } from '../scripts/guide/ready.ts';

for (const lang of ['ru', 'en'] as const) {
  test(`docs/${lang}/ready.md совпадает с каталогом`, () => {
    const now = readFileSync(readyFile(lang), 'utf8').replaceAll('\r\n', '\n');
    assert.ok(now === readyPage(lang), 'Шаблоны изменились. Обновите страницу: npm run guide:ready');
    langFrom(() => 'ru');
  });
}
