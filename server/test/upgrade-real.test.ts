// То же обновление, но как на сервере: программы лежат целиком, работают отдельными процессами и говорят со службой через inner.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { update } from '../../deploy/lib/flow.ts';
import { State } from '../../deploy/lib/hands.ts';
import { company } from './upgrade-kit.ts';

test('настоящие процессы двух версий: замер, перевод, проверка и запуск', async () => {
  const b = await company(true);
  try {
    const file = await b.release('1.1.0', { '1000_new.sql': 'create table extra (id int);' });
    const job = await update(b.h, { file });
    assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${b.text().slice(-3000)}`);
    assert.equal((await new State(b.h).load()).version, '1.1.0');
    await b.finish('two');
    assert.equal(await b.status(), 'done');
  } finally {
    await b.shut();
  }
});
