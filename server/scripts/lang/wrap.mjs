// Оборачивает русские тексты в tr или mark: node server/scripts/lang/wrap.mjs web/src/pages/finance [--dry]
// Склеенная строка `Заявка ${x}` становится tr('Заявка {x}', { x }). Что не удалось сделать чисто, печатает: это доделывают руками.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FUNCTIONS, isRussian, listFiles, root, scanFile } from './scan.mjs';

const quote = (s) => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\u00a0', '\\u00a0')}'`;
const KNOWN = { formatMoney: 'sum', money: 'sum', monthName: 'month', whenText: 'when', when: 'when', dateText: 'date', rateText: 'rate', baseName: 'base', processName: 'process' };

/** Имя подстановки по выражению: переводчик видит {name}, а не {1}. */
function nameFor(e) {
  switch (e.type) {
    case 'Identifier': return e.name.length > 1 ? e.name : 'n';
    case 'MemberExpression': return e.computed ? nameFor(e.object) : e.property.name === 'length' ? 'n' : e.property.name;
    case 'ChainExpression':
    case 'TSNonNullExpression':
    case 'ParenthesizedExpression':
    case 'TSAsExpression': return nameFor(e.expression);
    case 'LogicalExpression': return nameFor(e.left);
    case 'ConditionalExpression': return nameFor(e.consequent);
    case 'CallExpression': {
      const c = e.callee;
      if (c.type === 'Identifier') return KNOWN[c.name] ?? (e.arguments[0] && !FUNCTIONS.has(e.arguments[0].type) ? nameFor(e.arguments[0]) : 'value');
      if (c.type !== 'MemberExpression' || c.computed) return 'value';
      const m = c.property.name;
      if (KNOWN[m]) return KNOWN[m];
      if (m === 'join') return 'list';
      if (['toLowerCase', 'toUpperCase', 'toLocaleString', 'trim', 'replace', 'slice', 'toFixed', 'filter', 'map'].includes(m)) return nameFor(c.object);
      return m.length > 1 ? m : 'value';
    }
    default: return 'value';
  }
}

const bare = (n) => (['TSAsExpression', 'TSSatisfiesExpression'].includes(n.type) ? bare(n.expression) : n);

export function wrapFile(file, source = readFileSync(join(root, file), 'utf8')) {
  const { texts, program, lineOf } = scanFile(file, source);
  const web = file.startsWith('web/');
  const edits = [];
  const todo = [];
  const used = new Set();
  const src = (n) => source.slice(n.start, n.end);

  /** const VALUES: Forms = ['значение', …] в этом же файле. */
  const forms = new Map();
  for (const n of program.body) {
    const d = n.type === 'ExportNamedDeclaration' ? n.declaration : n;
    if (d?.type !== 'VariableDeclaration') continue;
    for (const x of d.declarations) {
      let init = x.init;
      while (init && ['TSAsExpression', 'TSSatisfiesExpression'].includes(init.type)) init = init.expression;
      if (init?.type === 'ArrayExpression' && init.elements.length === 3 && init.elements.every((e) => e?.type === 'Literal' && typeof e.value === 'string')) forms.set(x.id.name, init.elements.map((e) => e.value));
    }
  }
  const formsOf = (n) => (n?.type === 'Identifier' ? forms.get(n.name) : n?.type === 'ArrayExpression' && n.elements.length === 3 && n.elements.every((e) => e?.type === 'Literal') ? n.elements.map((e) => e.value) : null);

  /** Кусочки текста и выражения превращает в один ключ с подстановками. */
  const build = (parts) => {
    const params = new Map();
    const names = new Map();
    const add = (e, wish) => {
      const code = inner(e);
      const known = names.get(code);
      if (known) return known;
      let name = wish ?? nameFor(e);
      if (!/^\w+$/.test(name)) name = 'value';
      for (let i = 2; params.has(name); i++) name = `${name.replace(/\d+$/, '')}${i}`;
      params.set(name, code);
      names.set(code, name);
      return name;
    };
    let key = '';
    for (const p of parts) {
      if (typeof p === 'string') {
        key += p;
        continue;
      }
      const f = p.type === 'CallExpression' && p.callee.type === 'Identifier' && ['count', 'plural'].includes(p.callee.name) ? formsOf(p.arguments[1]) : null;
      if (f) {
        const name = add(p.arguments[0], p.arguments[0].type === 'Identifier' && p.arguments[0].name.length > 1 ? undefined : 'n');
        key += `${p.callee.name === 'count' ? `{${name}} ` : ''}{${name}|${f.join('|')}}`;
      } else {
        // Число печатает сама tr, по правилам языка.
        const c = p.type === 'CallExpression' && p.callee.type === 'MemberExpression' && p.callee.property.name === 'toLocaleString' && p.arguments.length === 1 ? p.callee.object : p;
        key += `{${add(c)}}`;
      }
    }
    const list = [...params].map(([k, v]) => (k === v ? k : `${k}: ${v}`));
    used.add('tr');
    return `tr(${quote(key)}${list.length ? `, { ${list.join(', ')} }` : ''})`;
  };

  /** Код выражения, внутри которого русские тексты тоже обёрнуты. */
  const inner = (node) => {
    const mine = texts.filter((t) => t.kind === 'loose' && t.start >= node.start && t.end <= node.end).sort((a, b) => b.start - a.start);
    let code = src(node);
    let last = Infinity;
    const outer = mine.filter((t) => !mine.some((o) => o !== t && o.start <= t.start && o.end >= t.end && (o.start < t.start || o.end > t.end)));
    for (const t of outer) {
      if (t.end > last) continue;
      const made = wrap(t);
      if (made === null) continue;
      code = code.slice(0, t.start - node.start) + made + code.slice(t.end - node.start);
      last = t.start;
    }
    return code;
  };

  const wrap = (t) => {
    const n = t.node;
    if (n.type === 'TemplateLiteral') {
      const parts = [];
      n.quasis.forEach((q, i) => {
        if (q.value.cooked) parts.push(q.value.cooked);
        if (n.expressions[i]) parts.push(n.expressions[i]);
      });
      if (n.expressions.some((e) => isRussian(src(e)) && !(e.type === 'CallExpression' && ['count', 'plural'].includes(e.callee.name)))) todo.push([t.line, src(n)]);
      return build(parts);
    }
    if (n.type !== 'Literal') return null;
    const deep = t.path.some((p) => FUNCTIONS.has(p.type));
    if (deep || web) {
      used.add('tr');
      return `tr(${quote(n.value)})`;
    }
    // Постоянный список целиком становится живым: live(…). Одиночная строка только отмечается.
    const top = t.path.find((p) => p.type === 'VariableDeclarator');
    if (top?.init && ['ObjectExpression', 'ArrayExpression'].includes(bare(top.init).type)) {
      if (!lives.has(top)) {
        lives.add(top);
        used.add('live');
        edits.push({ start: top.init.start, end: top.init.start, code: 'live(' }, { start: top.init.end, end: top.init.end, code: ')' });
      }
      return null;
    }
    used.add('mark');
    return `mark(${quote(n.value)})`;
  };

  const lives = new Set();
  const doneParents = new Set();
  const covered = [];
  for (const t of texts) {
    if (t.kind !== 'loose' || t.node.type !== 'JSXText') continue;
    const parent = t.path[t.path.length - 1];
    if (doneParents.has(parent)) continue;
    doneParents.add(parent);
    // Отрезки между элементами: в каждом текст и простые выражения идут вместе.
    let run = [];
    const runs = [];
    const isText = (c) => c.type === 'JSXText' || (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression' && !/<[A-Za-z>]/.test(src(c)) && c.expression.type !== 'LogicalExpression');
    for (const c of parent.children) {
      if (isText(c)) run.push(c);
      else {
        if (run.length) runs.push(run);
        run = [];
      }
    }
    if (run.length) runs.push(run);
    const between = parent.children.filter((c) => !isText(c) && !(c.type === 'JSXElement' && /size=\{\d+\}/.test(src(c)) && c.children.length === 0) && c.type !== 'JSXExpressionContainer');
    const logical = parent.children.some((c) => c.type === 'JSXExpressionContainer' && !isText(c) && isRussian(src(c)) && !/</.test(src(c)));
    if (between.length || logical) todo.push([t.line, src(parent).replace(/\s+/g, ' ').slice(0, 300)]);
    for (const r of runs) {
      if (!r.some((c) => c.type === 'JSXText' && isRussian(c.value))) continue;
      // Пробелы по краям остаются снаружи, как были.
      let [a, b] = [0, r.length - 1];
      while (r[a].type === 'JSXText' && !r[a].value.trim()) a++;
      while (r[b].type === 'JSXText' && !r[b].value.trim()) b--;
      const list = r.slice(a, b + 1);
      const first = list[0];
      const last = list[list.length - 1];
      const start = first.type === 'JSXText' ? first.start + (src(first).length - src(first).trimStart().length) : first.start;
      const end = last.type === 'JSXText' ? last.end - (src(last).length - src(last).trimEnd().length) : last.end;
      const parts = [];
      for (const c of list) {
        if (c.type !== 'JSXText') {
          if (c.expression.type === 'Literal' && typeof c.expression.value === 'string') parts.push(c.expression.value);
          else parts.push(c.expression);
          continue;
        }
        let s = src(c).replaceAll('&nbsp;', '\u00a0').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
        if (/&\w+;/.test(s)) todo.push([t.line, `знак ${s}`]);
        if (c === first) s = s.replace(/^[ \n\r\t]+/, '');
        if (c === last) s = s.replace(/[ \n\r\t]+$/, '');
        // Как в JSX: перенос строки между выражениями исчезает, внутри текста становится пробелом.
        s = s.replace(/^[ \t]*\n\s*/, '').replace(/\n\s*$/, '').replace(/[ \t]*\n\s*/g, ' ');
        if (s) parts.push(s);
      }
      if (list.some((c) => c.type === 'JSXExpressionContainer' && isRussian(src(c)) && !/^\{(count|plural)\(/.test(src(c)))) todo.push([t.line, src(parent).replace(/\s+/g, ' ').slice(0, 300)]);
      edits.push({ start, end, code: `{${build(parts)}}` });
      covered.push([start, end]);
    }
  }
  for (const t of texts) {
    if (t.kind !== 'loose' || t.node.type === 'JSXText') continue;
    if (covered.some(([a, b]) => t.start >= a && t.end <= b)) continue;
    // Внешняя строка уже заменила внутреннюю.
    if (texts.some((o) => o !== t && o.kind === 'loose' && o.node.type === 'TemplateLiteral' && o.start < t.start && o.end > t.end)) continue;
    const parent = t.path[t.path.length - 1];
    if (parent.type === 'ArrayExpression' && [...forms.values()].some((f) => f.length === parent.elements.length && f.every((x, i) => parent.elements[i]?.value === x))) continue;
    const code = wrap(t);
    if (code) edits.push({ start: t.start, end: t.end, code: parent.type === 'JSXAttribute' ? `{${code}}` : code });
  }
  if (!edits.length) return { source, edits: 0, todo };
  let out = source;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.code + out.slice(e.end);
  return { source: addImport(file, out, used), edits: edits.length, todo, lineOf };
}

/** Дописывает tr и mark в импорт из i18n. */
export function addImport(file, source, names) {
  const web = file.startsWith('web/');
  const from = file.startsWith('shared/') ? (posix.dirname(file) === 'shared/src' ? './i18n.ts' : `${posix.relative(posix.dirname(file), 'shared/src')}/i18n.ts`) : '@crm/shared/i18n';
  const { program } = scanFile(file, source);
  const imports = program.body.filter((n) => n.type === 'ImportDeclaration');
  const have = imports.find((n) => n.source.value === from && n.importKind !== 'type' && n.specifiers.every((s) => s.type === 'ImportSpecifier'));
  const has = new Set((have?.specifiers ?? []).filter((s) => s.importKind !== 'type').map((s) => s.local.name));
  const need = [...names].filter((n) => !has.has(n));
  if (!need.length) return source;
  if (have) {
    const old = source.slice(have.start, have.end);
    const list = old.match(/\{([^}]*)\}/)[1].split(',').map((s) => s.trim()).filter(Boolean);
    const all = [...list, ...need].sort((a, b) => a.replace(/^type /, '').localeCompare(b.replace(/^type /, '')));
    return source.slice(0, have.start) + old.replace(/\{[^}]*\}/, `{ ${all.join(', ')} }`) + source.slice(have.end);
  }
  const line = `import { ${need.sort().join(', ')} } from '${from}';\n`;
  // Рядом с остальными импортами из общего кода, иначе после пакетов и до своих файлов.
  const shared = imports.filter((n) => n.source.value.startsWith('@crm/shared/'));
  const own = imports.find((n) => n.source.value.startsWith('.'));
  const next = shared.find((n) => n.source.value > from) ?? null;
  if (next) return source.slice(0, next.start) + line + source.slice(next.start);
  if (shared.length) return source.slice(0, shared.at(-1).end + 1) + line + source.slice(shared.at(-1).end + 1);
  if (own) return source.slice(0, own.start) + line + source.slice(own.start);
  if (imports.length) return source.slice(0, imports.at(-1).end + 1) + line + source.slice(imports.at(-1).end + 1);
  const at = program.body[0]?.start ?? 0;
  void web;
  return `${source.slice(0, at)}${line}\n${source.slice(at)}`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes('--dry');
  for (const arg of process.argv.slice(2).filter((a) => !a.startsWith('--'))) {
    for (const file of listFiles().filter((f) => f === arg || f.startsWith(`${arg}/`))) {
      const old = readFileSync(join(root, file), 'utf8');
      const r = wrapFile(file, old);
      if (!r.edits) continue;
      if (dry) console.log(r.source);
      else writeFileSync(join(root, file), r.source);
      console.log(`${file}: ${r.edits}`);
      const seen = new Set();
      for (const [line, text] of r.todo) if (!seen.has(text)) seen.add(text) && console.log(`  ${line}: ${text.slice(0, 260)}`);
    }
  }
}
