// Поле «Он и отвечает за строку» закрыто от роли: ответственного она всё равно видит, и сказать об этом нужно до применения.
import { ownerFieldOf } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { loadFields } from '../../core/rows.ts';
import { following } from '../bases/owner.ts';
import type { ApplyContext } from './registry.ts';

/** fresh: ключи полей, которые закрывают сейчас. Нет значения: сейчас ставят саму отметку. */
export async function tellSeen(ctx: ApplyContext, baseId: string, fresh?: string[]): Promise<void> {
  const lead = ownerFieldOf(await loadFields(ctx.tx, baseId));
  if (!lead) return;
  const [base, key] = [ctx.names.key('bases', baseId), ctx.names.key(`bases/${baseId}/fields`, lead.id)];
  if (fresh && !fresh.includes(key!)) return;
  const { closed } = await following(ctx.tx, baseId, lead);
  if (closed.length) ctx.warn('rights', tr('База {base}: поле «{field}» скрыто, но кого в нём записали, всё равно видно: он отвечает за строку. Это касается {list}', { base: ctx.name(`bases.${base}`), field: lead.name, list: closed.join(', ') }), `bases.${base}.fields.${key}`);
}
