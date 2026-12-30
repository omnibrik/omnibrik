// Сводка записи вызовов: какой адрес, операцию или инструмент агента не тронула ни одна проверка, а у чего не проверен отказ.
//   CRM_HITS=hits.jsonl npm test
//   node server/scripts/hits.mjs hits.jsonl [--all]
import { readFileSync } from 'node:fs';

const [file, ...flags] = process.argv.slice(2);
if (!file) {
  console.error('Нужен файл записи: node server/scripts/hits.mjs hits.jsonl');
  process.exit(1);
}
const list = JSON.parse(readFileSync(`${file}.list`, 'utf8'));
const hits = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x));
const byKey = Map.groupBy(hits, (h) => (h.op ? `op ${h.op}` : h.tool ? `tool ${h.tool}` : `${h.m} ${h.u}`));
const good = (s) => s < 400;
const sum = (rows) => rows.reduce((n, x) => n + x.n, 0);

function table(title, keys) {
  const rows = keys.map((key) => {
    const all = byKey.get(key) ?? [];
    return { key, all, ok: all.some((x) => good(x.s)), no: all.some((x) => !good(x.s)), rights: all.some((x) => x.s === 403 || x.s === 401 || x.s === 404), bad: all.some((x) => [400, 409, 413, 415, 422, 429].includes(x.s)), crash: all.filter((x) => x.s === 500) };
  });
  const show = (what, part) => {
    console.log(`\n${title}: ${what}: ${part.length} из ${rows.length}`);
    for (const r of flags.includes('--all') ? part : part.slice(0, 60)) console.log(`  ${r.key}${r.all.length ? `  (${sum(r.all)}: ${[...new Set(r.all.map((x) => x.s))].sort().join(', ')})` : ''}`);
    if (!flags.includes('--all') && part.length > 60) console.log(`  … и ещё ${part.length - 60}, полностью с --all`);
  };
  show('не вызвал никто', rows.filter((r) => !r.all.length));
  show('нет удачного ответа', rows.filter((r) => r.all.length && !r.ok));
  show('нет ни одного отказа', rows.filter((r) => r.ok && !r.no));
  show('нет отказа на негодные данные', rows.filter((r) => r.ok && r.no && !r.bad));
  if (rows.some((r) => r.crash.length)) show('ответ 500', rows.filter((r) => r.crash.length));
}
console.log(`Записано вызовов: ${sum(hits)}, файлов проверок: ${new Set(hits.map((x) => x.from)).size}`);
table('Адреса', list.routes);
table('Операции', list.operations.map((x) => `op ${x.id}`));
table('Инструменты агента', list.tools.map((x) => `tool ${x}`));
