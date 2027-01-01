// Готовые шаблоны по-английски: ставятся, публикуются, а схема и «показать текстом» читаются без русских слов.
// Запускают это english-processes-1 и english-processes-2. SHOW=1 печатает все предложения: так их проще прочитать глазами.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'rolldown';
import type { Plan } from '@crm/shared/config/doc';
import type { ProcessDef, Step } from '@crm/shared/process';
import { emptyDef } from '@crm/shared/process';
import { allSteps } from '@crm/shared/tree';
import { config, root } from '../src/config.ts';
import { defLines } from '../src/modules/config/def-text.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { testApp, type TestApp } from './helpers.ts';

config.lang = 'en';
const RUSSIAN = /[а-яё«»№⟨⟩]/i;

interface Model {
  makeCtx: (look: unknown, def: ProcessDef) => unknown;
  sentence: (s: Step, ctx: unknown) => { text: string }[];
  describe: (s: Step, ctx: unknown) => { label: string; title: { text: string }[]; detail?: string; aside?: string };
  startParts: (ctx: unknown) => { text: string }[];
  branchLine: (s: Step, b: unknown, ctx: unknown) => string;
  addWords: (lang: 'en', words: Record<string, string>) => void;
  langFrom: (fn: () => 'en') => void;
}
/** Подписи на схеме строит интерфейс. Собираем его модель так же, как для браузера, но без экрана. */
async function model(): Promise<Model> {
  const page = (x: string) => JSON.stringify(resolve(root, 'web/src/pages/processes/model', x));
  // Постоянные списки интерфейса переводятся при загрузке, поэтому язык задаётся раньше всего остального.
  const files: Record<string, string> = {
    'virtual:lang': `import { addWords, langFrom } from '@crm/shared/i18n'; import words from ${JSON.stringify(resolve(root, 'shared/src/lang/en.json'))}; addWords('en', words); langFrom(() => 'en');`,
    'virtual:model': `import 'virtual:lang'; export { makeCtx } from ${page('context.ts')}; export { sentence, describe, startParts, branchLine } from ${page('text.ts')};`,
    // Запросы и вход модели не нужны, а без браузера они не запустятся.
    'virtual:app': 'export const api = {}, useGet = () => ({}), useDirectory = () => ({}), useMe = () => ({});',
  };
  const made = await build({
    input: 'virtual:model', write: false, platform: 'node', logLevel: 'silent',
    plugins: [{ name: 'virtual', resolveId: (id) => (id in files ? id : /\/app\/(api|session)$/.test(id) ? 'virtual:app' : id === '@crm/shared/i18n' ? resolve(root, 'shared/src/i18n.ts') : null), load: (id) => files[id] ?? null }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(made.output[0].code).toString('base64')}`);
}
const words = await model();

async function lookups(t: TestApp) {
  const get = async <T>(url: string) => (await t.admin.get<T>(url)).body;
  const d = await get<any>('/directory');
  const by = (list: { id: string }[]) => (id: string | null) => list.find((x) => x.id === id);
  const view = { ...d, role: by(d.roles), team: by(d.teams), user: by(d.users), base: by(d.bases), kind: by(d.kinds), process: by(d.processes), category: by(d.categories), account: by(d.accounts) };
  const [items, actions, calculators, services, papers, me] = await Promise.all([get<any[]>('/processes'), get<any[]>('/actions'), get<any[]>('/calculators'), get<any[]>('/connections/tools'), get<any[]>('/papers'), get<any>('/me')]);
  const world = {
    access: me.access, base: (id: string) => view.base(id)?.fields, baseName: (id: string) => view.base(id)?.name ?? '?', role: () => true, user: () => true, team: () => true, category: () => true, account: () => true,
    accountCurrency: (id: string) => view.account(id)?.currency, secret: () => true, action: (id: string) => actions.find((a) => a.id === id), actionCap: () => undefined, process: () => true,
    processName: (id: string) => view.process(id)?.name ?? '?', form: (id: string) => view.process(id)?.form ?? [], mayStart: () => true, paper: (id: string) => papers.find((p) => p.id === id), service: (id: string) => services.find((s) => s.id === id),
    calculator: (id: string) => calculators.find((c) => c.id === id)?.def ?? null, our: d.companyFields,
  };
  return { d: view, items, actions, calculators, services, world };
}

/** На каждый шаблон своя пустая система, поэтому они разложены по двум файлам: их можно запускать рядом. */
export function inEnglish(half: 0 | 1): void {
  for (const { id } of BUILTIN.filter((_, i) => i % 2 === half)) {
    test(`шаблон ${id} по-английски`, async () => {
      const t = await testApp({ empty: true });
      try {
        const body = { templateId: id, publish: true };
        const plan = (await t.admin.post<Plan>('/config/plan', body)).body;
        assert.deepEqual(plan.problems, []);
        const done = await t.admin.post('/config/apply', { ...body, stamp: plan.stamp });
        assert.equal(done.status, 200, JSON.stringify(done.body));
        const look = await lookups(t);
        const lines: string[] = plan.changes.flatMap((c) => [c.title, ...c.lines]);
        for (const x of await t.sql<{ name: string; draft: ProcessDef; published: number | null }[]>`select name, draft, published from processes order by name`) {
          assert.ok(x.published, x.name);
          const ctx = words.makeCtx(look, x.draft);
          const join = (parts: { text: string }[]) => parts.map((p) => p.text).join('');
          lines.push(`\n# ${x.name}`, `> ${join(words.startParts(ctx))}`);
          for (const s of allSteps(x.draft.steps)) {
            const info = words.describe(s, ctx);
            lines.push(`- ${join(words.sentence(s, ctx))}   [${[info.label, info.detail, info.aside].filter(Boolean).join(' | ')}]`);
            if ('branches' in s) for (const b of s.branches ?? []) lines.push(`    ${words.branchLine(s, b, ctx)}`);
          }
          // Описание для сравнения настройки и для агента сервер строит сам.
          lines.push('', ...defLines({ ...emptyDef(), start: x.draft.start }, x.draft, (ref) => `“${ref}”`));
        }
        if (process.env.SHOW) console.log(lines.join('\n'));
        assert.deepEqual(lines.filter((x) => RUSSIAN.test(x)), []);
      } finally {
        await t.close();
      }
    });
  }
}
