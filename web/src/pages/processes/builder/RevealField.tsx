// Явное решение автора: какие секреты и скрытые значения уходят человеку снаружи целиком.
import { isCovered } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Ref } from '@crm/shared/process';
import { clientShow, seeOf } from '@crm/shared/sight';
import { Field, Toggle } from '../../../ui/kit';
import { useCtx } from './context';

/** only: показывать лишь те, что уже стоят в тексте. */
export function RevealField({ q, hint, value, only, onChange }: { q: string; hint: string; value: Ref[]; only?: Ref[]; onChange: (reveal: Ref[] | undefined) => void }) {
  const { usable, later } = useCtx();
  const list = usable.filter((v) => (isCovered(v.field) || clientShow(v.field) !== 'full' || (value.includes(v.ref) && seeOf(v.field))) && (value.includes(v.ref) || (only ? only.includes(v.ref) : !later(v))));
  const lost = value.filter((r) => !list.some((v) => v.ref === r));
  if (!list.length && !lost.length) return null;
  const put = (next: Ref[]) => onChange(next.length ? next : undefined);
  return (
    <Field q={q} hint={hint}>
      {list.map((v) => <Toggle key={v.ref} on={value.includes(v.ref)} onChange={(on) => put(on ? [...value, v.ref] : value.filter((x) => x !== v.ref))}>{v.field.name}</Toggle>)}
      {lost.length > 0 && <button type="button" className="link" onClick={() => put(value.filter((r) => !lost.includes(r)))}>{tr('Убрать значения, которых больше нет: {n}', { n: lost.length })}</button>}
    </Field>
  );
}
