// Пробная копия создаётся и там, где включён кабинет клиента: он принимает только опубликованные процессы, а в копии их публикуют не сразу.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PortalSettings } from '@crm/shared/portal';
import { kit, publish, step } from './portal-kit.ts';
import { copyApp } from './sandbox-kit.ts';

test('кабинет клиента и форма на сайте переходят в копию вместе с процессом', async () => {
  const t = await copyApp();
  try {
    const k = await kit(t);
    const form = await publish(t, {
      start: { kind: 'link' }, title: 'Обращение', teams: null, form: [{ id: 'text', name: 'Что случилось', type: 'text', required: true }],
      steps: [step('task', { id: 'read', title: 'Прочитать', who: { kind: 'user', userId: k.master.id }, action: 'читает', form: [] })],
    });
    await k.save({ site: { ...k.settings.site, forms: [form] } });
    const state = await t.make(t.tab(t.admin.cookie));
    assert.equal(state.status, 'ready', JSON.stringify(state));
    const [row] = await t.inside()<{ value: PortalSettings }[]>`select value from settings where key = 'portal'`;
    assert.equal(row.value.on, true);
    assert.deepEqual(row.value.processes.map((p) => p.name), ['Ремонт']);
    assert.equal(row.value.site.forms.length, 1);
    const [works] = await t.inside()<{ yes: boolean }[]>`select published is not null as yes from processes where id = ${row.value.processes[0].id}`;
    assert.equal(works.yes, true);
  } finally {
    await t.close();
  }
});
