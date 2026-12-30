// Блок на карточке сотрудника: чем он подтверждает вход и сброс, если телефон потерян.
import { tr } from '@crm/shared/i18n';
import { WAYS, type UserSignin } from '@crm/shared/signin';
import { api, useGet, useSend } from '../../../app/api';
import { useCan, useDirectory, useMe } from '../../../app/session';
import { ConfirmButton } from '../../../ui/kit';

export function UserSigninBlock({ userId }: { userId: string }) {
  const me = useMe();
  const d = useDirectory();
  const may = useCan('users') && me.id !== userId;
  const { data } = useGet<UserSignin>(may ? `/users/${userId}/signin` : null);
  const reset = useSend(() => api.post(`/users/${userId}/signin/reset`), { refresh: [`/users/${userId}/signin`], done: tr('Второй шаг сброшен') });
  if (!data?.ways.length) return null;
  return (
    <section className="card-block">
      <h3>{tr('Второй шаг входа')}</h3>
      <p className="hint">{data.ways.map((w) => tr(WAYS[w].name)).join(', ')}</p>
      {data.mayReset ? (
        <ConfirmButton title={tr('Сбросить второй шаг: {name}?', { name: d.user(userId)?.name ?? '' })} text={tr('Нужно, если человек потерял телефон. Все его способы, запасные коды и открытые входы исчезнут, а он получит уведомление. Сначала убедитесь, что просит именно он.')} confirm={tr('Сбросить')} disabled={reset.isPending} onConfirm={() => reset.mutate()}>{tr('Сбросить второй шаг')}</ConfirmButton>
      ) : <p className="hint">{tr('Права этого сотрудника шире ваших, поэтому сбросить второй шаг может только администратор.')}</p>}
    </section>
  );
}
