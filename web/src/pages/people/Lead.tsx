import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { useCan, useDirectory, useMe } from '../../app/session';
import { Toggle } from '../../ui/kit';
import { useChoices } from '../settings/Choices';

/**
 * «Руководит этой командой» под выбором команды у нового сотрудника. Роль руководителя сама по себе командой не управляет:
 * без этой отметки решения по команде получал бы администратор. Пока её не трогали, она стоит у роли руководителя в команде без руководителя.
 */
export function useLead(f: { teamId: string | null; roleIds: string[] }) {
  const d = useDirectory();
  const me = useMe();
  const rules = useChoices().data?.values;
  const manages = useCan('teams');
  const [said, say] = useState<boolean | null>(null);
  const team = d.team(f.teamId);
  const may = !!team && manages && (rules?.teamLeads !== 'admin' || isAdmin(me.access));
  const on = may && (said ?? (!team.leadId && f.roleIds.some((id) => d.role(id)?.key === 'lead')));
  const now = d.user(team?.leadId)?.name;
  return {
    on,
    reset: () => say(null),
    field: may && (
      <div className="input-field">
        <Toggle on={on} onChange={say}>{tr('Руководит этой командой')}</Toggle>
        <small className="hint">
          {now ? (on ? tr('Сейчас командой руководит {name}. Новый сотрудник его заменит.', { name: now }) : tr('Сейчас командой руководит {name}.', { name: now })) : tr('Решения и просроченные задачи команды приходят её руководителю. Пока его нет, их получает администратор.')}
        </small>
      </div>
    ),
  };
}
