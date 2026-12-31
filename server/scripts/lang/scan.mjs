// Разбор исходников: какие русские тексты есть и идут ли они через перевод.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'rolldown/experimental';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const PLACES = ['shared/src', 'server/src', 'web/src', 'deploy'];
/** Кавычки «ёлочки» и № тоже свои у каждого языка. */
export const isRussian = (s) => /[а-яё«»№]/i.test(s);

/** Номер аргумента с текстом. Остальное переводит тот, кто текст показывает. */
const FIRST = { tr: 0, trParts: 0, phraseParts: 0, rich: 0, phrase: 0, mark: 0, trIn: 1, told: 0, bad: 0, nowhere: 0, missing: 0, conflict: 0, forbidden: 0, AppError: 2, ruleSays: 2 };
/** Второй аргумент bad и четвёртый AppError: ошибки по полям. */
const FIELDS = { bad: 1, AppError: 3 };
const ZOD = new Set(['min', 'max', 'length', 'regex', 'refine', 'guid', 'uuid', 'url', 'email', 'int', 'positive', 'nonnegative', 'nonempty', 'gt', 'gte', 'lt', 'lte', 'startsWith', 'endsWith', 'string', 'number', 'enum', 'literal', 'multipleOf', 'date', 'datetime', 'array', 'custom', 'union', 'check', 'superRefine', 'boolean', 'object', 'includes', 'iso']);
const MATCH = new Set(['replace', 'replaceAll', 'split', 'includes', 'startsWith', 'endsWith', 'indexOf', 'test', 'has', 'localeCompare']);
export const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
/** Сквозь них текст проходит как есть. */
const THROUGH = new Set(['ConditionalExpression', 'LogicalExpression', 'ParenthesizedExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression']);

export function listFiles(only = PLACES) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(e.name)) out.push(path);
    }
  };
  only.forEach(walk);
  return out.sort();
}

const calleeName = (c) => (c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed ? c.property.name : null);
export const jsxText = (raw) => raw.replace(/\s*\n\s*/g, '\n').replace(/^\n|\n$/g, '').replaceAll('\n', ' ');

/** Как текст показан: tr, phrase, mark, forms, error, zod, describe, dev, skip, или loose, если перевод его не увидит. */
function kindOf(node, path, source) {
  let child = node;
  let i = path.length - 1;
  for (; i >= 0; i--) {
    const p = path[i];
    if (p.type === 'ConditionalExpression' && p.test === child) return ['loose'];
    if (!THROUGH.has(p.type)) break;
    child = p;
  }
  const p = path[i];
  if (!p) return ['loose'];
  if (p.type === 'CallExpression' || p.type === 'NewExpression') {
    const name = calleeName(p.callee);
    const at = p.arguments.indexOf(child);
    const free = p.callee.type === 'Identifier';
    if (free && FIRST[name] === at) return [['tr', 'trIn', 'told', 'trParts', 'phraseParts', 'rich'].includes(name) ? 'tr' : name === 'phrase' || name === 'mark' ? name : 'error'];
    if (!free && name === 'describe') return ['describe'];
    // Что ищут или заменяют в чужом тексте, людям не показывают.
    if (!free && MATCH.has(name)) return ['match'];
    if (!free && ZOD.has(name) && !['startsWith', 'endsWith', 'includes'].includes(name)) return ['zod'];
    // Ошибка программиста, а не человека: до экрана не доходит, вместо неё показывают «Что-то сломалось».
    if (p.type === 'NewExpression' && name === 'Error') return ['dev'];
  }
  if (p.type === 'ArrayExpression') {
    const call = path[i - 1];
    if (call?.type === 'CallExpression' && call.callee.type === 'Identifier' && (call.callee.name === 'count' || call.callee.name === 'plural') && call.arguments[1] === p) return ['forms', p, [call.callee.name]];
    // const VALUES: Forms = ['значение', 'значения', 'значений'], в том числе внутри списка единиц.
    const typed = path.findLast((x) => x.type === 'VariableDeclarator')?.id.typeAnnotation;
    const under = call?.type === 'Property' && call.value === p ? call.key.name : null;
    // unit: ['день', 'дня', 'дней'] у правил компании
    if (p.elements.length === 3 && under === 'unit') return ['forms', p, ['count', 'plural']];
    // words: ['пароль', 'password']: по этим словам узнают поле, их пишут сразу на всех языках.
    if (under === 'words') return ['match'];
    if (p.elements.length === 3 && typed && /\bForms\b|\[string, string, string\]/.test(source.slice(typed.start, typed.end))) return ['forms', p, ['count', 'plural']];
  }
  // bad('…', { поле: 'что не так' }), .refine(fn, { message: '…' }), { message: '…' } у addIssue
  if (p.type === 'Property' && p.value === child) {
    // { ru: 'Заметки', en: 'Notes' }: модуль сам приносит текст на двух языках.
    if (p.key.name === 'ru' && path[i - 1].properties?.some((x) => x.key?.name === 'en')) return ['match'];
    // Слова формул переводит exprIn, а не словарь.
    if (p.key.name === 'expr') return ['expr'];
    const [obj, call] = [path[i - 1], path[i - 2]];
    if (call && (call.type === 'CallExpression' || call.type === 'NewExpression') && obj.type === 'ObjectExpression') {
      const name = calleeName(call.callee);
      const at = call.arguments.indexOf(obj);
      if (call.callee.type === 'Identifier' && FIELDS[name] === at) return ['error'];
      if (['message', 'error'].includes(p.key.name) && (ZOD.has(name) || name === 'addIssue')) return ['zod'];
    }
  }
  // Пример запроса переводится целиком, вместе с названиями полей: trDeep в viewOf.
  if (path.some((x) => x.type === 'Property' && x.key.name === 'example')) return ['mark'];
  if (path.some((x, k) => x.type === 'CallExpression' && x.callee.name === 'live' && !path.slice(k).some((y) => FUNCTIONS.has(y.type)))) return ['mark'];
  // Почему у адреса нет операции для агента: это читают только разработчики.
  if (p.type === 'Property' && p.key.name === 'none') return ['skip'];
  if (p.type === 'TaggedTemplateExpression') return ['sql'];
  if (p.type === 'BinaryExpression' && /^[!=]=/.test(p.operator)) return ['compare'];
  return ['loose'];
}

/** Описание или сообщение схемы сервер читает один раз, при запуске: tr там навсегда останется на одном языке. Нужен later(() => tr(…)). */
function early(path) {
  const inside = path.findLastIndex((x) => FUNCTIONS.has(x.type));
  if (inside < 0) return !path.some((x) => x.type === 'IfStatement');
  return path.slice(inside).some((x) => x.type === 'CallExpression' && x.callee.type === 'MemberExpression' && (ZOD.has(x.callee.property.name) || x.callee.property.name === 'describe') && !/^(Math|Array|Object|Number)$/.test(x.callee.object.name ?? ''));
}
/** Комментарий «без перевода: почему» на строке с текстом, над ней или в начале файла (тогда на весь файл). */
const SKIP = /без перевода:/i;

export function scanFile(file, source = readFileSync(join(root, file), 'utf8')) {
  const { program, errors, comments } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  const starts = [0];
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (at) => {
    let [a, b] = [0, starts.length - 1];
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (starts[m] <= at) a = m;
      else b = m - 1;
    }
    return a + 1;
  };
  const skipped = new Set();
  let whole = false;
  // Файл с готовым наполнением: его строки переводит trDeep, когда документ собран.
  const data = comments.some((c) => /^\s*перевод: trDeep/i.test(c.value));
  const first = program.body[0]?.start ?? source.length;
  for (const c of comments) {
    if (!SKIP.test(c.value)) continue;
    if (c.end <= first && c.value.trimStart().toLowerCase().startsWith('весь файл')) whole = true;
    const line = lineOf(c.end);
    skipped.add(lineOf(c.start));
    if (!source.slice(starts[lineOf(c.start) - 1], c.start).trim()) skipped.add(line + 1);
  }
  const texts = [];
  const seenForms = new Set();
  const go = (n, path) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const x of n) go(x, path);
      return;
    }
    if (typeof n.type !== 'string') return;
    let value = null;
    if (n.type === 'Literal' && typeof n.value === 'string') value = n.value;
    else if (n.type === 'TemplateLiteral') value = n.quasis.map((q) => q.value.cooked).join('{}');
    else if (n.type === 'JSXText') value = jsxText(n.value);
    if (value !== null && isRussian(value)) {
      const parent = path[path.length - 1];
      const isKey = parent?.type === 'Property' && parent.key === n && !path.some((x) => x.type === 'Property' && x.key.name === 'example');
      const type = /^TS.*Type$/.test(parent?.type ?? '');
      if (!isKey && !type) {
        let [kind, array, uses] = kindOf(n, path, source);
        const line = lineOf(n.start);
        if (kind === 'tr' && /^(server|shared)\//.test(file) && early(path)) kind = 'loose';
        if (skipped.has(line) || (whole && kind === 'loose')) kind = 'skip';
        else if (data && kind === 'loose') kind = 'mark';
        if (kind === 'forms') {
          if (!seenForms.has(array)) {
            seenForms.add(array);
            const forms = array.elements.map((e) => e?.value);
            if (forms.every((f) => typeof f === 'string')) for (const use of uses) texts.push({ file, line, start: array.start, end: array.end, kind, key: `${use === 'count' ? '{n} ' : ''}{n|${forms.join('|')}}`, node: array, path: [...path] });
            else texts.push({ file, line, start: array.start, end: array.end, kind: 'loose', value, node: n, path: [...path] });
          }
        } else {
          // Склейку перевести нельзя: у ключа не будет постоянного текста.
          const glued = n.type === 'TemplateLiteral' && n.expressions.length > 0;
          if (glued && !['skip', 'dev', 'sql', 'compare', 'match', 'expr'].includes(kind)) kind = 'loose';
          const translated = ['tr', 'phrase', 'mark', 'error', 'zod', 'describe'].includes(kind);
          texts.push({ file, line, start: n.start, end: n.end, kind, value, node: n, path: [...path], ...(translated ? { key: value } : {}) });
          // Текст в кавычках внутри формулы шаблона увидит человек: текст("Продажа: "; {Товар}).
          if (kind === 'expr') for (const [, text] of value.matchAll(/"([^"]*)"/g)) if (isRussian(text)) texts.push({ file, line, start: n.start, end: n.end, kind: 'mark', value: text, node: n, path: [...path], key: text });
        }
      }
    }
    path.push(n);
    for (const k in n) if (k !== 'type' && k !== 'parent') go(n[k], path);
    path.pop();
  };
  go(program, []);
  return { source, program, texts, lineOf };
}
export const short = (file) => relative(root, resolve(root, file)).replaceAll('\\', '/');
