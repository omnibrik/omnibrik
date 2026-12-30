// Номер версии один на всех: его называет CHANGELOG.md, а сама CRM, модули и метка выпуска берут оттуда же.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseNews } from '@crm/shared/upgrade/system';
import { CRM_VERSION } from '../src/modules/plugins/schema.ts';
import { ownVersion } from '../src/modules/system/version.ts';

const root = resolve(import.meta.dirname, '../..');
const ask = (...args: string[]) => spawnSync(process.execPath, [resolve(root, '.github/scripts/version.mjs'), ...args], { encoding: 'utf8', windowsHide: true });

test('CRM, модули и выпуск по метке называют одну и ту же версию', () => {
  const [{ version }] = parseNews(readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8')).news;
  assert.deepEqual([ownVersion().version, CRM_VERSION, ask().stdout.trim()], [version, version, version]);
  const wrong = ask('v999.0.0');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /Метка v999\.0\.0/);
});
