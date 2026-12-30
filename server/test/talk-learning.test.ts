// Обучение на шаге, безопасные ссылки и раздел документа настройки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Guide, Step } from '@crm/shared/process';
import { findMentions, safeLink, videoEmbed } from '@crm/shared/talk';
import { publishDef, testApp, upload, type Client, type TestApp } from './talk-kit.ts';

let t: TestApp;
let worker: Client;
let stranger: Client;
before(async () => {
  t = await testApp();
  worker = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Новичок' });
  stranger = await t.user({ roles: ['tester'], team: 'Команда 2', name: 'Посторонний' });
});
after(() => t.close());

const guide = (more: Partial<Guide> = {}): Guide => ({ show: true, blocks: [{ id: 'b1', kind: 'text', text: 'Откройте **сайт**' }], checks: ['Проверил дважды'], must: true, rev: 1, ...more });
const work = (id: string, more: Partial<Step> = {}): Step => ({ id, kind: 'task', who: { kind: 'user', userId: worker.id }, action: 'проверяет', form: [{ id: 'note', name: 'Заметка', type: 'text' }], due: null, late: 'remind', watchers: [], ...more }) as Step;
const begin = async (processId: string) => {
  const { requestId } = (await t.admin.post(`/processes/${processId}/start`, { data: {} })).body;
  return (await t.sql<{ id: string }[]>`select id from tasks where request_id = ${requestId} and status = 'open'`)[0].id;
};

test('обязательную инструкцию не обойти прямым запросом, новая редакция просит прочитать снова', async () => {
  const processId = await publishDef(t, [work('one', { guide: guide() })]);
  const task = await begin(processId);
  const locked = (await worker.get(`/tasks/${task}`)).body;
  assert.deepEqual([locked.learning.locked, locked.form, locked.learning.parts[0].read], [true, [], false], 'форма приходит только после «Понятно»');
  // Выключенное обучение обязательного не отменяет.
  assert.equal((await worker.put('/learning/me', { on: false })).body.on, false);
  assert.equal((await worker.get(`/tasks/${task}`)).body.learning.locked, true);
  const refused = await worker.post(`/tasks/${task}/complete`, { data: {} });
  assert.deepEqual([refused.status, refused.body.error.code], [403, 'guide']);
  assert.equal((await stranger.post('/learning/read', { taskId: task, stepId: 'one', rev: 1 })).status, 404);
  assert.equal((await worker.post('/learning/read', { taskId: task, stepId: 'one', rev: 2 })).status, 409);
  assert.equal((await worker.post('/learning/read', { taskId: task, stepId: 'one', rev: 1 })).status, 200);
  assert.equal((await worker.get(`/tasks/${task}`)).body.form.length, 1);
  assert.equal((await worker.post(`/tasks/${task}/complete`, { data: {} })).status, 200);

  const again = async (g: Guide) => {
    const { body } = await t.admin.get(`/processes/${processId}`);
    const { rev } = (await t.admin.put(`/processes/${processId}/draft`, { rev: body.rev, def: { ...body.def, steps: [work('one', { guide: g })] } })).body;
    assert.equal((await t.admin.post(`/processes/${processId}/publish`, { rev })).status, 200);
    return (await worker.get(`/tasks/${await begin(processId)}`)).body;
  };
  assert.equal((await again(guide({ checks: ['Поправили опечатку'] }))).learning, undefined, 'мелкая правка не требует читать заново');
  assert.equal((await again(guide({ rev: 2 }))).learning.locked, true);

  const stats = (await t.admin.get(`/processes/${processId}/learning`)).body.steps.find((s: { stepId: string }) => s.stepId === 'one');
  assert.deepEqual([stats.read[0].userId, stats.read[0].old, stats.waiting], [worker.id, true, [worker.id]]);
  assert.equal((await worker.get(`/processes/${processId}/learning`)).status, 403);
});

test('решения пачкой и строки тоже ждут инструкцию, а необязательную можно свернуть и выключить', async () => {
  const approval = { ...work('ok'), kind: 'approval', mode: 'one', reject: null, form: [] } as unknown as Step;
  const task = await begin(await publishDef(t, [approval], { guide: guide() }));
  const bulk = (await worker.post('/tasks/decide', { ids: [task], ok: true })).body;
  assert.deepEqual([bulk.done, bulk.failed.length], [[], 1]);
  const free = await begin(await publishDef(t, [work('free', { guide: guide({ must: false }) })]));
  await worker.put('/learning/me', { on: null });
  assert.equal((await worker.get(`/tasks/${free}`)).body.learning.locked, false);
  await worker.put('/learning/fold', { taskId: free, stepId: 'free', folded: true });
  assert.equal((await worker.get(`/tasks/${free}`)).body.learning.parts[0].folded, true);
  await t.admin.put('/learning/settings', { off: [await t.id('roles', 'junior')] });
  assert.equal((await worker.get(`/tasks/${free}`)).body.learning, undefined, 'для роли обучение сначала выключено');
  await worker.put('/learning/me', { on: true });
  assert.ok((await worker.get(`/tasks/${free}`)).body.learning, 'но сотрудник включил его себе');
  await t.admin.put('/learning/settings', { off: [] });
});

test('картинку из инструкции видит исполнитель, но не посторонний', async () => {
  const processId = await publishDef(t, [work('pic')]);
  const file = await upload(t, t.admin, 'шаг.png', 'image/png', `/processes/${processId}/guide-files`);
  const { body } = await t.admin.get(`/processes/${processId}`);
  const { rev } = (await t.admin.put(`/processes/${processId}/draft`, { rev: body.rev, def: { ...body.def, steps: [work('pic', { guide: guide({ blocks: [{ id: 'p', kind: 'image', file, caption: '' }] }) })] } })).body;
  await t.admin.post(`/processes/${processId}/publish`, { rev });
  await begin(processId);
  await t.sql`delete from grants where object in ('kind', 'process') and role_id in (select role_id from user_roles where user_id in (${worker.id}, ${stranger.id}))`;
  assert.equal((await worker.get(`/files/${file}`)).status, 200);
  assert.equal((await stranger.get(`/files/${file}`)).status, 404);
});

test('опасные ссылки и разметка безвредны', async () => {
  for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,<script>', 'vbscript:x', '//evil', 'java\nscript:alert(1)']) assert.equal(safeLink(bad), null, bad);
  assert.equal(safeLink('https://a.kz/?q=<script>'), 'https://a.kz/?q=%3Cscript%3E');
  for (const bad of ['https://evil.com/watch?v=dQw4w9WgXcQ', 'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)//youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/"onload=x', 'https://vimeo.com/javascript']) assert.equal(videoEmbed(bad), null, bad);
  assert.equal(videoEmbed('https://youtu.be/dQw4w9WgXcQ?t=5'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(videoEmbed('https://vimeo.com/123456789'), 'https://player.vimeo.com/video/123456789');
  assert.deepEqual(findMentions('@Анна Петрова и @Анна, а почта x@Анна нет', [{ name: 'Анна' }, { name: 'Анна Петрова' }]).map((m) => m.items[0].name), ['Анна Петрова', 'Анна']);
  // Текст хранится как написан, а файл с именем-разметкой и чужим типом скачивается, но не открывается в браузере.
  const task = await begin(await publishDef(t, [work('x')]));
  const [{ request_id }] = await t.sql`select request_id from tasks where id = ${task}`;
  const file = await upload(t, worker, '<img src=x onerror=alert(1)>.html', 'text/html');
  const text = '<script>alert(1)</script> javascript:alert(1)';
  assert.equal((await worker.post(`/talk/requests/${request_id}`, { text, files: [file] })).status, 200);
  const [m] = (await worker.get(`/talk/requests/${request_id}`)).body.messages;
  assert.equal(m.text, text);
  const r = await t.app.inject({ url: `/api/files/${file}`, headers: { cookie: worker.cookie } });
  assert.equal(r.headers['content-type'], 'application/octet-stream');
  assert.match(String(r.headers['content-disposition']), /^attachment; filename="file"; filename\*=UTF-8''[\w%.-]+$/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  const part = await t.app.inject({ url: `/api/files/${file}`, headers: { cookie: worker.cookie, range: 'bytes=2-5' } });
  assert.deepEqual([part.statusCode, part.rawPayload.length], [206, 4]);
});

test('настройка переносится документом на пустую систему без потерь', async () => {
  const base = (await t.admin.post('/bases', { name: 'Клиенты магазина' })).body.id;
  const phone = (await t.admin.post(`/bases/${base}/fields`, { name: 'Телефон', type: 'phone' })).body.id;
  const role = await t.id('roles', 'lead');
  const ok = async (r: Promise<{ status: number; body: unknown }>) => assert.equal((await r).status, 200, JSON.stringify((await r).body));
  await ok(t.admin.put('/inbox/settings', { baseId: base, phoneField: phone, assign: { mode: 'rules', rules: [{ words: ['опт'], to: { kind: 'role', roleId: role } }, { to: { kind: 'owner' } }] } }));
  await ok(t.admin.post('/inbox/replies', { name: 'Приветствие', text: `{{name}}, ваш номер {{client.${phone}}}?` }));
  await ok(t.admin.put('/grants', { roleId: role, object: 'inbox', objectId: '*', rights: { scope: 'team' } }));
  await ok(t.admin.put('/learning/settings', { off: [role] }));
  await publishDef(t, [
    { id: 'ask', kind: 'message', text: 'Здравствуйте, {{row.' + phone + '}}', files: [], wait: true, reply: { id: 'a', name: 'Ответ', type: 'long' }, due: { n: 1, unit: 'day' } },
    work('last', { who: { kind: 'lead' }, guide: guide() } as Partial<Step>),
  ], { start: { kind: 'client', channels: [], words: ['цена'], on: 'first', baseId: base } });

  const first = (await t.admin.post('/config/export', {})).body;
  assert.equal(first.inbox?.phone ?? first.parts?.inbox?.phone, 'telefon', JSON.stringify(first).slice(0, 300));
  const other = await testApp({ empty: true });
  try {
    const plan = await other.admin.post('/config/plan', { doc: first });
    assert.equal(plan.status, 200, JSON.stringify(plan.body).slice(0, 2000));
    const applied = await other.admin.post('/config/apply', { doc: first, stamp: plan.body.stamp });
    assert.equal(applied.status, 200, JSON.stringify(applied.body).slice(0, 2000));
    const second = (await other.admin.post('/config/export', {})).body;
    const of = (d: any, k: string) => d[k] ?? d.parts?.[k];
    for (const k of ['inbox', 'replies', 'learning', 'rights']) assert.deepEqual(of(second, k), of(first, k), k);
    const def = (d: any) => (Object.values(of(d, 'processes')) as any[]).find((p) => p.def.start.kind === 'client').def;
    assert.deepEqual(def(second), def(first));
    assert.equal((await other.admin.post('/config/plan', { doc: first })).body.changes?.filter((c: { part: string }) => c.part !== 'processes').length, 0);
  } finally {
    await other.close();
  }
});
