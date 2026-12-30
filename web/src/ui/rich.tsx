import { Fragment, type ReactNode } from 'react';
import { trParts, type Params } from '@crm/shared/i18n';

/**
 * Перевод фразы, внутри которой не только текст: в другом языке ссылка или число могут стоять в другом месте.
 * rich('Доходы {sum}', { sum: <Sum … /> }), rich('Ведёт <a>процесс выплаты</a>', { a: (text) => <Link …>{text}</Link> })
 */
export function rich(text: string, parts: Record<string, ReactNode | ((inner: string) => ReactNode)>, params?: Params): ReactNode {
  const wraps = Object.entries(parts).filter((x): x is [string, (inner: string) => ReactNode] => typeof x[1] === 'function');
  const values = Object.fromEntries(Object.entries(parts).filter(([, v]) => typeof v !== 'function')) as Record<string, ReactNode>;
  const cut = (s: string): ReactNode[] => {
    for (const [name, make] of wraps) {
      const [before, inside, ...rest] = s.split(new RegExp(`</?${name}>`));
      if (inside !== undefined) return [...cut(before), make(inside), ...cut(rest.join(''))];
    }
    return [s];
  };
  return trParts<ReactNode>(text, values, params).flatMap((x) => (typeof x === 'string' ? cut(x) : [x])).map((x, i) => <Fragment key={i}>{x}</Fragment>);
}
