// Права роли на «Входящие» и начальное значение обучения. Часть страницы роли.
import type { Scope } from '@crm/shared/rights';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { Select, Toggle } from '../../ui/kit';
import './talk.css';

const RANK: Scope[] = ['none', 'own', 'team', 'all'];

export function RoleTalk({ roleId, scope, own, onScope }: { roleId: string; scope: Scope; /** Своя область: выдать больше, чем есть у самого, нельзя. */ own: Scope; onScope: (scope: Scope) => void }) {
  const { data } = useGet<{ off: string[] }>('/learning/settings');
  const save = useSend((off: string[]) => api.put('/learning/settings', { off }), { refresh: ['/learning'] });
  const names: Record<Scope, string> = { none: tr('Закрыты'), own: tr('Свои и свободные'), team: tr('Своей команды и свободные'), all: tr('Все диалоги') };
  const options = RANK.filter((s) => s === scope || RANK.indexOf(s) <= RANK.indexOf(own)).map((value) => ({ value, label: names[value] }));
  return (
    <section className="rights-section">
      <h2>{tr('Переписка и обучение')}</h2>
      <div className="role-talk">
        <div className="input-field">
          <span>{tr('Диалоги с клиентами во «Входящих»')}</span>
          <Select label={tr('Диалоги с клиентами во «Входящих»')} value={scope} options={options} onChange={onScope} />
          <small className="hint">{tr('Кому они закрыты, видят в заявке только сообщения по этой заявке.')}</small>
        </div>
        {data && (
          <>
            <Toggle on={!data.off.includes(roleId)} onChange={(on) => !save.isPending && save.mutate(on ? data.off.filter((x) => x !== roleId) : [...data.off, roleId])}>{tr('Сначала показывать обучение в задачах')}</Toggle>
            <p className="hint">{tr('Сотрудник может выключить или включить его себе сам. Обязательные инструкции показываются всегда.')}</p>
          </>
        )}
      </div>
    </section>
  );
}
