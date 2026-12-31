// Общее для тестов «Отдел продаж», «Недвижимость», «Туризм» и «Страхование».
import assert from 'node:assert/strict';
import type { Block } from '@crm/shared/section';
import { config } from '../src/config.ts';
import { registerChannel } from '../src/core/channels.ts';
import { day, ok, type Stand } from './business-kit.ts';
import type { Client } from './helpers.ts';

/** Ожидание закончилось: наступило время, когда заявка продолжается сама. */
export async function wake(s: Stand): Promise<void> {
  await s.t.sql`update timers set fire_at = now() - interval '1 second' where done_at is null and isfinite(fire_at) and kind in ('time', 'date')`;
  await s.t.settle();
  await s.t.settle();
}
/** Наступил день, который стоит в поле. Дату передвигают задним числом, поэтому отметка о прошлом срабатывании этой строки стирается. */
export async function due(s: Stand, base: string, id: string, field: string): Promise<void> {
  await s.t.sql`delete from date_runs where row_id = ${id}`;
  await s.move(base, id, field, day(-1));
  await s.tick();
}
/** Файл собирается в стороне: ждём, пока заявка дойдёт до нужного места. */
export async function until(s: Stand, what: string, fine: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    await s.t.settle();
    if (await fine()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(`Не дождались: ${what}. ${JSON.stringify(await s.requests())}`);
}
/** Канал, который принимает и файлы. */
export function letters(): { sent: { to: string; text: string; files: number }[]; off: () => void } {
  const sent: { to: string; text: string; files: number }[] = [];
  let on = true;
  registerChannel({
    id: 'letters', name: 'Проверочный канал', icon: 'mail', address: 'phone', first: true, limits: { text: 4000, files: 5, fileSize: 10_000_000 }, ready: async () => on,
    send: async (m: { address: string; text: string; files?: unknown[] }) => { sent.push({ to: m.address, text: m.text, files: m.files?.length ?? 0 }); return { externalId: `letter-${sent.length}` }; },
  } as never);
  return { sent, off: () => { on = false; } };
}
/** Разделы, которые человек видит, и их блоки: каждый открывается и считается, пустых мест вместо закрытых данных нет. */
export async function screens(s: Stand, who: Client): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const { id, name } of await ok<{ id: string; name: string }[]>(s.t.admin.get('/sections'))) {
    const card = await who.get<{ blocks: Block[] }>(`/sections/${id}`);
    if (card.status !== 200) continue;
    const whole = (await ok<{ blocks: Block[] }>(s.t.admin.get(`/sections/${id}`))).blocks;
    assert.deepEqual(card.body.blocks.map((b) => b.id), whole.map((b) => b.id), `${name}: блок закрыт тому, для кого раздел сделан`);
    for (const b of card.body.blocks) {
      if (b.kind === 'report') await ok(who.post(`/data/sections/${id}/${b.id}/run`, {}));
      if (b.kind === 'base') {
        const seen = (await ok(who.get(`/bases/${b.baseId}`))).fields.map((f: { id: string }) => f.id) as string[];
        assert.deepEqual(b.columns.filter((c) => !c.startsWith('@') && !seen.includes(c)), [], `${name}, ${b.title}: столбец закрыт`);
        await ok(who.post(`/bases/${b.baseId}/query`, { filter: b.filter }));
      }
    }
    out[name] = card.body.blocks.map((b) => b.id);
  }
  return out;
}
/** Отчёты, которые человек видит: каждый считается. */
export async function figures(who: Client): Promise<Record<string, { rows: { label: string; cells: { v: number }[][] }[]; total: { v: number }[][]; funnel: { label: string; count: number }[] | null }>> {
  const out: Record<string, never> = {};
  for (const r of await ok<{ id: string; name: string }[]>(who.get('/reports'))) out[r.name] = (await ok(who.post(`/data/reports/${r.id}/run`, {}))) as never;
  return out;
}
/** Клиент отвечает по личной ссылке из последней открытой заявки этого процесса. Возвращает то, что он увидел на странице. */
export async function answer(s: Stand, process: string, data: object): Promise<string> {
  const { id } = (await s.requests()).filter((r) => r.process === process && r.status === 'active').at(-1)!;
  const { now } = await ok<{ now: { link: string | null }[] }>(s.t.admin.get(`/requests/${id}`));
  const url = `/api${now.find((x) => x.link)!.link!.slice(config.publicUrl.length)}`;
  const page = await s.t.app.inject({ url });
  const r = await s.t.app.inject({ method: 'POST', url, payload: { data } });
  assert.equal(r.statusCode, 200, r.body);
  await s.rest();
  return page.body;
}
