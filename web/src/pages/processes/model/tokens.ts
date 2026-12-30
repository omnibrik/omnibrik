// В текстах и формулах человек видит названия в фигурных скобках, хранятся ссылки по id:
//   текст:   «Платёж {{data.sum}}» ↔ «Платёж {Сумма}»
//   формула: «{data.sum} * 2»      ↔ «{Сумма} * 2»
import { tr } from '@crm/shared/i18n';
import type { ValueInfo } from '@crm/shared/values';

export type TokenKind = 'text' | 'expr';
const SECRET = tr('Секрет');
const isRef = (s: string) => /^(data|row|step|req)\.|^(today|now)$/.test(s);

export function toNames(stored: string, values: ValueInfo[], kind: TokenKind): string {
  const name = (ref: string) => (ref === 'secret' ? SECRET : (values.find((v) => v.ref === ref)?.field.name ?? (isRef(ref) ? `?${ref}` : ref)));
  return stored.replace(kind === 'text' ? /\{\{([^{}]+)\}\}/g : /\{([^{}]+)\}/g, (_, ref: string) => `{${name(ref.trim())}}`);
}
/** loose: не различать большие и маленькие буквы. Во время набора нельзя, иначе прыгает курсор. */
export function toRefs(shown: string, values: ValueInfo[], kind: TokenKind, loose = false): string {
  const norm = (s: string) => (loose ? s.trim().toLowerCase() : s);
  return shown.replace(/\{([^{}]+)\}/g, (whole, name: string) => {
    const ref = name === SECRET && kind === 'text' ? 'secret' : name.startsWith('?') ? name.slice(1) : values.find((v) => norm(v.field.name) === norm(name))?.ref;
    if (!ref) return whole;
    return kind === 'text' ? `{{${ref}}}` : `{${ref}}`;
  });
}
