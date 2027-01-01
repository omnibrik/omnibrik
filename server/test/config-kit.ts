// Общее для проверок готовых шаблонов вместе: документы всех шаблонов и книг каталога, установка и сверка живой системы.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { isObj, type ConfigDoc, type Obj, type Plan } from '@crm/shared/config/doc';
import type { FieldDef } from '@crm/shared/fields';
import type { ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { loadUser } from '../src/core/access.ts';
import { RECIPES } from '../src/modules/config/recipes/index.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { toDoc } from '../src/modules/config/templates/kit.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type TestApp } from './helpers.ts';

export type Items = Record<string, Obj & { name: string }>;
export type Field = Omit<FieldDef, 'id'> & { base?: string };
export const items = (doc: ConfigDoc, part: string): Items => (isObj(doc.parts[part]) ? (doc.parts[part] as Items) : {});
export const shown = BUILTIN.filter((b) => !b.hidden);
/** Всё, что может лечь в одну систему: шаблоны и книги каталога. */
export const docs = [...shown.map((b) => ({ id: b.id, make: () => toDoc(b) as ConfigDoc })), ...RECIPES.map((r) => ({ id: `recipes/${r.id}`, make: () => toDoc({ name: r.id, about: '', parts: r.parts }) as ConfigDoc }))].map((x) => ({ ...x, doc: x.make() }));

const stands: TestApp[] = [];
export const stand = async (): Promise<TestApp> => { const t = await testApp({ empty: true }); stands.push(t); return t; };
// Каждая система держит свои соединения с базой: оставить их открытыми до конца файла значит однажды занять все.
afterEach(async () => { for (const t of stands.splice(0)) await t.close(); });

export const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
export const plan = (t: TestApp, target: object): Promise<Plan> => ok(t.admin.post('/config/plan', { publish: true, ...target }));
export async function install(t: TestApp, target: object): Promise<Plan> {
  const p = await plan(t, target);
  assert.deepEqual(p.problems, [], JSON.stringify(target).slice(0, 80));
  if (p.changes.length) await ok(t.admin.post('/config/apply', { publish: true, ...target, stamp: p.stamp }));
  return p;
}
export const now = async (t: TestApp): Promise<ConfigDoc> => ok(t.admin.post('/config/export', {}));
export const names = (doc: ConfigDoc, part: string) => Object.values(items(doc, part)).map((x) => x.name);
export const twice = (list: string[]) => list.map((x) => x.toLowerCase()).filter((x, i, all) => all.indexOf(x) !== i);

/** Чего процесс не может знать заранее: каналы клиентам ещё не подключены. */
export const later = /подключает администратор|выберите основную валюту/;
export async function healthy(t: TestApp): Promise<void> {
  const { access } = (await loadUser(t.sql, t.admin.id))!;
  // Мир один на всех: в большой системе он собирается дольше, чем идёт сама проверка.
  const world = await loadWorld(t.sql, access);
  for (const x of await t.sql<{ id: string; name: string; draft: ProcessDef }[]>`select id, name, draft from processes where archived_at is null`) {
    assert.deepEqual(checkDef(x.draft, { ...world, processId: x.id }).issues.filter((i) => !later.test(i.text)), [], x.name);
  }
}

/** Шаблон только что встал на пустую систему: лишних предупреждений нет, каждый процесс опубликован и проходит проверку. */
export async function works(t: TestApp, p: Plan): Promise<void> {
  assert.deepEqual(p.warnings.filter((w) => w.kind === 'note' || w.kind === 'loss' || w.kind === 'code'), []);
  assert.deepEqual((await t.sql<{ name: string }[]>`select name from processes where published is null and archived_at is null`).map((x) => x.name), [], 'не опубликованы');
  await healthy(t);
}

/** Каждый со всеми остальными. Проверок больше тысячи, и каждая это полное сравнение, поэтому они разложены по четырём файлам: их можно запускать рядом. */
export const pairs = (part: 1 | 2 | 3 | 4) => test(`любые два шаблона ставятся вместе в любом порядке, часть ${part} из 4`, async (c) => {
  for (const first of shown.filter((_, i) => i % 4 === part - 1)) {
    await c.test(first.id, async () => {
      const t = await testApp({ empty: true });
      try {
        // Система здесь всё равно пустая, поэтому заодно проверяется и сам шаблон.
        await works(t, await install(t, { templateId: first.id }));
        const was = await now(t);
        for (const next of shown) {
          const p = await plan(t, { templateId: next.id });
          assert.deepEqual(p.problems, [], `${first.id}, потом ${next.id}`);
          assert.deepEqual(p.changes.filter((x) => x.kind === 'remove'), []);
          if (next === first) assert.deepEqual(p.changes, []);
          // Вторых «Клиентов» и второго «Управляющего» не будет: новое названо иначе, чем то, что уже есть.
          for (const x of p.changes.filter((y) => y.kind === 'add' && ['bases', 'roles', 'kinds'].includes(y.part))) {
            const name = /«(.+)»/.exec(x.title)![1];
            assert.ok(!names(was, x.part).some((y) => y.toLowerCase() === name.toLowerCase()), `${first.id}, потом ${next.id}: ${x.title}`);
          }
        }
      } finally {
        await t.close();
      }
    });
  }
});

/** Все шаблоны в одной системе, один за другим. */
export const allAtOnce = (title: string, list: typeof shown) => test(`все шаблоны сразу, ${title}: общее одно, процессы целы, а повторная установка ничего не меняет`, async () => {
  const t = await stand();
  for (const b of list) await install(t, { templateId: b.id });
  const doc = await now(t);
  for (const part of ['roles', 'bases', 'kinds']) assert.deepEqual(twice(names(doc, part)), [], part);
  for (const [key, b] of Object.entries(items(doc, 'bases'))) assert.deepEqual(twice(Object.values(b.fields as Record<string, Field>).map((f) => f.name)), [], key);
  const clients = names(doc, 'bases').filter((n) => /^клиенты/i.test(n));
  assert.deepEqual(clients, ['Клиенты']);
  await healthy(t);
  for (const b of list) assert.deepEqual((await plan(t, { templateId: b.id })).changes, [], b.id);
});

// ——— Откат ———

/** «Сотрудники» и статья зарплаты нужны самой системе, они остаются после первого же шаблона. */
const KEPT = { bases: ['staff'], categories: ['salary'] };
export function rest(doc: ConfigDoc): unknown {
  const parts = structuredClone(doc.parts) as Record<string, any>;
  for (const [part, keys] of Object.entries(KEPT)) for (const k of keys) delete parts[part]?.[k];
  for (const r of Object.values(parts.rights ?? {}) as any[]) for (const k of KEPT.bases) delete r.bases?.[k];
  return parts;
}
/** Отменить последнюю установку. Возвращает, о чём предупредили. */
export async function undo(t: TestApp): Promise<string[]> {
  const { id } = (await ok(t.admin.get('/config/history'))).items[0];
  const back = await ok<Plan>(t.admin.post('/config/plan', { undo: id }));
  assert.deepEqual(back.problems, []);
  await ok(t.admin.post('/config/apply', { undo: id, stamp: back.stamp }));
  return back.warnings.map((w) => w.text);
}
/** Слова, по которым видно, что человеку показали ключ вместо названия. */
const RAW = /«[a-z]+_[a-z0-9_]+»|\b(bases|roles|rights|processes)\.[a-z]/;

async function around(t: TestApp, templateId: string): Promise<void> {
  const was = rest(await now(t));
  const p = await install(t, { templateId });
  const said = [...p.warnings.map((w) => w.text), ...p.changes.flatMap((x) => x.lines)];
  assert.deepEqual(said.filter((x) => RAW.test(x)), [], 'ключи вместо названий');
  await healthy(t);
  const told = await undo(t);
  assert.deepEqual(told.filter((x) => RAW.test(x)), [], 'ключи вместо названий в откате');
  // Роль, у которой забрали всю базу, её полей не увидит: пугать этим незачем.
  assert.deepEqual(told.filter((x) => /видит поле|менять поле|останется как сейчас/.test(x) && !/^(База «Сотрудники»|Статья «Зарплата»)/.test(x)), []);
  const next = rest(await now(t));
  assert.deepEqual(next, was);
}
/** Каждый шаблон ставят, откатывают, и от него ничего не остаётся. own: своя настройка компании, которая стоит до них. */
export const cleanUndo = (title: string, list: typeof shown, own?: ConfigDoc) => test(title, async (c) => {
  const t = await testApp({ empty: true });
  try {
    if (own) await install(t, { doc: own });
    for (const b of list) await c.test(b.id, () => around(t, b.id));
  } finally {
    await t.close();
  }
});
