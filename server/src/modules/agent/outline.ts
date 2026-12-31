// JSON Schema коротким текстом: модель читает его в несколько раз дешевле, а смысл тот же.
import { isObj, type Obj } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';

const MAX_DEPTH = 9;
const KIND: Record<string, string> = { string: 'text', integer: 'int', number: 'number', boolean: 'true|false', null: 'null' };

export function outline(schema: Obj, defs: Obj = {}, about: (kind: string, name: string) => string | undefined = () => undefined): string[] {
  const out: string[] = [];
  /** Описанное один раз второй раз не повторяем: условия отбора и поля форм встречаются всюду. */
  const seen = new Map<string, string>();
  const open = (s: Obj): Obj => (typeof s.$ref === 'string' ? { ...(defs[s.$ref.split('/').at(-1)!] as Obj), ...(s.description ? { description: s.description } : {}) } : s);
  /** Определение, которое ссылается само на себя (список значений, внутри которого снова значения), второй раз не раскрываем. */
  const again = (raw: Obj, refs: string[]): boolean => typeof raw.$ref === 'string' && refs.includes(raw.$ref);
  const deeper = (raw: Obj, refs: string[]): string[] => (typeof raw.$ref === 'string' ? [...refs, raw.$ref] : refs);
  const variants = (s: Obj): Obj[] => (s.anyOf ?? s.oneOf ?? []) as Obj[];
  const short = (raw: Obj, refs: string[] = []): string => {
    if (again(raw, refs)) return 'any';
    const s = open(raw);
    const own = deeper(raw, refs);
    if ('const' in s) return JSON.stringify(s.const);
    if (Array.isArray(s.enum)) return s.enum.map((x) => JSON.stringify(x)).join('|');
    if (variants(s).length) return [...new Set(variants(s).map((x) => short(x, own)))].join(' | ');
    if (Array.isArray(s.type)) return s.type.map((t) => KIND[String(t)] ?? String(t)).join('|');
    if (s.type === 'array') return `[${isObj(s.items) ? short(s.items, own) : ''}]`;
    if (s.type === 'object' || s.properties || s.additionalProperties) return s.properties ? '{…}' : tr('{ ключ: … }');
    return KIND[String(s.type)] ?? 'any';
  };
  const inner = (raw: Obj, refs: string[] = []): Obj[] => {
    if (again(raw, refs)) return [];
    const s = open(raw);
    const own = deeper(raw, refs);
    if (s.type === 'array' && isObj(s.items)) return inner(s.items, own);
    if (isObj(s.additionalProperties) && !s.properties) return inner(s.additionalProperties, own);
    if (variants(s).length) return variants(s).flatMap((x) => inner(x, own));
    return s.properties ? [s] : [];
  };
  const walk = (s: Obj, depth: number, path: string): void => {
    const pad = '  '.repeat(depth);
    const props = s.properties as Record<string, Obj>;
    const kind = isObj(props.kind) && 'const' in props.kind ? String(props.kind.const) : '';
    for (const [name, raw] of Object.entries(props)) {
      if (name === 'kind' && kind) continue;
      const p = open(raw);
      // У вложенного объекта пояснение своё: «where» у записи на время и «where» у поля формы означают разное.
      const own = p.description ? tr(String(p.description)) : '';
      const text = (!kind && own) || (about(kind, name) ?? own);
      const usual = 'default' in p && p.default !== null && !isObj(p.default) && !(Array.isArray(p.default) && !p.default.length) && p.default !== '' ? ` = ${JSON.stringify(p.default)}` : '';
      out.push(`${pad}${name}${(s.required as string[] | undefined)?.includes(name) ? '*' : ''}: ${short(raw)}${usual}${text ? `. ${text}` : ''}`);
      const list = inner(raw);
      if (!list.length || depth >= MAX_DEPTH) continue;
      const mark = JSON.stringify(list);
      const before = seen.get(mark);
      if (before) {
        out.push(`${pad}  ${tr('(как {path})', { path: before })}`);
        continue;
      }
      seen.set(mark, `${path}${name}`);
      for (const x of list) {
        const own = isObj((x.properties as Obj).kind) ? ((x.properties as Obj).kind as Obj).const : undefined;
        if (own !== undefined) out.push(`${pad}  kind ${JSON.stringify(own)}${((x.properties as Obj).kind as Obj).description ? `. ${tr(String(((x.properties as Obj).kind as Obj).description))}` : ''}`);
        walk(x, depth + (own === undefined ? 1 : 2), `${path}${name}.`);
      }
    }
  };
  for (const x of inner(schema)) {
    const own = isObj((x.properties as Obj).kind) ? ((x.properties as Obj).kind as Obj).const : undefined;
    if (own !== undefined) out.push(`kind ${JSON.stringify(own)}`);
    walk(x, own === undefined ? 0 : 1, '');
  }
  return out;
}
