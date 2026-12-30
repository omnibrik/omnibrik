// Тексты модуля на нескольких языках. В файле они лежат все, а в систему настройка встаёт на одном.
import { isObj, type Obj } from '@crm/shared/config/doc';
import type { Json } from '@crm/shared/fields';
import { isLang, type Lang } from '@crm/shared/i18n';
import { say, type PluginFile, type PluginSetting, type Words } from '@crm/shared/plugin';
import { companyLang } from '../../core/lang.ts';

const isWords = (v: Obj): boolean => {
  const all = Object.entries(v);
  return all.length > 0 && all.every(([k, x]) => isLang(k) && typeof x === 'string');
};
const inOne = (v: unknown, l: Lang): unknown =>
  Array.isArray(v) ? v.map((x) => inOne(x, l)) : !isObj(v) ? v : isWords(v) ? say(v as Words, l) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inOne(x, l)]));
/**
 * Настройка модуля строками: дальше её разбирают так же, как любую другую. langOf: язык объекта по его адресу в файле, bases.goods.
 * Права ролей проходят как есть: текстов в них нет, а под ключом ru может стоять чья-то база.
 */
export const speak = (config: PluginFile['config'], langOf: (address: string) => Lang): PluginFile['config'] =>
  Object.fromEntries(Object.entries(config).map(([part, list]) => [part, part === 'rights' || !isObj(list) ? list : Object.fromEntries(Object.entries(list).map(([key, x]) => [key, inOne(x, langOf(`${part}.${key}`))]))]));

/** Обычное значение настройки. Текст в нём тоже бывает на нескольких языках: приветствие, подпись. */
export const usual = (s: PluginSetting): Json | undefined => inOne(s.default, companyLang()) as Json | undefined;

/** Свойства, в которых пишут для людей. Слова не латиницей заметны и в остальных. */
const TEXTS = ['name', 'about', 'why', 'label', 'hint', 'confirm', 'title', 'text', 'action', 'question', 'caption', 'comment', 'subject', 'task', 'note', 'total', 'left', 'right'];
/** Здесь слова для программ, а не для людей. */
const SILENT = ['author', 'code', 'pages', 'sign', 'headers', 'body', 'expr', 'url', 'word'];
const silent = (v: Obj, key: string, path: string[]): boolean =>
  SILENT.includes(key) || (path.length === 1 && path[0] === 'config' && key === 'rights') || (path.length === 3 && path[1] === 'bases' && key === 'title') || (v.kind === 'action' && key === 'action') || (v.kind === 'code' && key === 'inputs');

/** Каких текстов не хватает: язык → адреса. Языки берутся из самого файла, поэтому модуль на одном языке проходит без замечаний. */
export function untranslated(file: Obj): Map<Lang, string[]> {
  const found: { at: string; has: Lang[] }[] = [];
  const used = new Set<Lang>();
  const walk = (v: unknown, path: string[]): void => {
    const add = (has: Lang[]) => {
      const short = path.slice(path[0] === 'config' ? 1 : 0);
      found.push({ at: (short.length > 1 && ['name', 'label'].includes(short.at(-1)!) ? short.slice(0, -1) : short).join('.'), has });
    };
    if (typeof v === 'string') {
      const text = v.replace(/\{\{[^{}]*\}\}/g, '');
      const foreign = /[^\P{L}\p{Script=Latin}]/u.test(text);
      // На каком языке написана просто строка, видно только по буквам.
      if (foreign || (TEXTS.includes(path.at(-1)!) && /\p{L}/u.test(text))) add([foreign ? 'ru' : 'en']);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, isObj(x) && typeof x.id === 'string' ? x.id : String(i)]));
    else if (isObj(v) && isWords(v)) {
      const all = Object.keys(v) as Lang[];
      for (const l of all) used.add(l);
      add(all.filter((l) => String(v[l]).trim()));
    } else if (isObj(v)) for (const [k, x] of Object.entries(v)) if (!silent(v, k, path)) walk(x, [...path, k]);
  };
  walk(file, []);
  return new Map([...used].map((l): [Lang, string[]] => [l, found.filter((x) => !x.has.includes(l)).map((x) => x.at)]).filter(([, list]) => list.length));
}
