// Общее для тестов обсуждения и обучения: публикация процесса и загрузка файла.
import assert from 'node:assert/strict';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import type { Client, TestApp } from './helpers.ts';

export { testApp, type Client, type TestApp } from './helpers.ts';

let n = 0;
export async function publishDef(t: TestApp, steps: Step[], extra: Partial<ProcessDef> = {}): Promise<string> {
  const kindId = (await t.sql<{ id: string }[]>`select id from process_kinds order by position limit 1`)[0].id;
  const made = await t.admin.post('/processes', { kindId, name: `Проверка ${++n}`, def: { ...emptyDef(), steps, ...extra } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const done = await t.admin.post(`/processes/${made.body.id}/publish`, { rev: 1 });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return made.body.id;
}

export async function upload(t: TestApp, who: Client, name: string, mime: string, url = '/files'): Promise<string> {
  const edge = 'граница'.length + 'x'.repeat(20);
  const body = Buffer.concat([Buffer.from(`--${edge}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: ${mime}\r\n\r\n`), Buffer.from('содержимое'), Buffer.from(`\r\n--${edge}--\r\n`)]);
  const r = await t.app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: who.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${edge}` }, payload: body });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
}
