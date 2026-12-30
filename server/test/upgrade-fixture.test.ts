// Каждый вышедший выпуск хранится снимком: компания со всеми возможностями и заявками, которые остановились на каждом шаге.
// Нынешняя версия обязана открыть любой из них, ничего не потерять и довести начатое до того же итога. Сама работа: upgrade-fixture-open.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

const open = (version: string) => new Promise<{ code: number | null; out: string }>((done) => {
  const child = spawn(process.execPath, [resolve(import.meta.dirname, 'upgrade-fixture-open.ts'), version], { env: { ...process.env, NODE_TEST_CONTEXT: undefined }, windowsHide: true });
  let out = '';
  for (const x of [child.stdout, child.stderr]) x.setEncoding('utf8').on('data', (text: string) => void (out += text));
  child.on('error', (e) => void (out += String(e))).on('close', (code) => done({ code, out }));
});

describe('вышедшие версии открываются нынешней', { concurrency: 2 }, () => {
  for (const version of readdirSync(resolve(import.meta.dirname, 'fixtures'))) {
    test(`компания на версии ${version}: переход ничего не теряет, начатые заявки доходят до того же итога`, async () => {
      const r = await open(version);
      assert.equal(r.code, 0, r.out);
    });
  }
});
