// «Оформление» в настройках: тема и цвет компании и то, из чего сотрудник выбирает себе. Сохраняется сразу.
import { Link } from 'wouter';
import type { Brand } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { SKIN_IDS, SKINS, type SkinId } from '@crm/shared/skins';
import { api, queryClient, useSend } from '../../app/api';
import { useBrand, useOwnLook } from '../../app/brand';
import { colorOf } from '../../app/look';
import { useMe } from '../../app/session';
import { AccentPicker, SkinTiles } from '../../ui/skins';
import { ChoiceGroupList } from './Choices';

type Patch = Partial<Pick<Brand, 'color'> & Brand['look']>;
/** Что действует и как это сменить. Отмеченное сразу видно на плитке, а тема встаёт с ответом сервера. */
function useCompanyLook() {
  const brand = useBrand();
  const save = useSend((patch: Patch) => api.put<Brand>('/brand', patch).then((b) => queryClient.setQueryData(['/brand'], b)), { refresh: ['/brand', '/me'], done: tr('Сохранено') });
  const { skin, skins, color }: Required<Patch> = { ...brand.look, color: brand.color, ...(save.isPending ? save.variables : {}) };
  return { skin, skins, color, save };
}

export function CompanySkin() {
  const { skin, save } = useCompanyLook();
  const mine = useMe().look.skin;
  return (
    <>
      <SkinTiles label={tr('Тема компании')} value={skin} options={SKIN_IDS.map((id) => ({ value: id, skin: id }))} onChange={(id) => save.mutate({ skin: id })} />
      <small className="hint">{mine && mine !== skin ? tr('В ней систему видят все, кто не выбрал себе другую. У вас стоит своя, поэтому ваш экран не изменится.') : tr('В ней систему видят все. У кого стоит своя тема, тот её сохранит.')}</small>
    </>
  );
}
export function CompanyColor() {
  const { color, save } = useCompanyLook();
  return <AccentPicker value={colorOf(color)} none={tr('Как у темы')} onChange={(next) => save.mutate({ color: next })} />;
}

function Allowed() {
  const { skin, skins, save } = useCompanyLook();
  const set = (id: SkinId, on: boolean) => save.mutate({ skins: SKIN_IDS.filter((x) => x === skin || (x === id ? on : skins.includes(x))) });
  return (
    <div className="skin-allow" role="group" aria-label={tr('Какие темы сотрудник может поставить себе')}>
      {SKIN_IDS.map((id) => (
        <label key={id} className="toggle">
          <input type="checkbox" checked={id === skin || skins.includes(id)} disabled={id === skin} onChange={(e) => set(id, e.target.checked)} />
          <span>{tr(SKINS[id].name)}{id === skin && <small className="hint"> {tr('тема компании')}</small>}</span>
        </label>
      ))}
    </div>
  );
}

export function Look() {
  const own = useOwnLook();
  return (
    <div className="settings-parts">
      <section>
        <h2>{tr('Тема компании')}</h2>
        <CompanySkin />
        {own && <p><Link href="/me/look" className="link">{tr('Поставить тему только себе')}</Link></p>}
      </section>
      <section><h2>{tr('Цвет выделения')}</h2><CompanyColor /></section>
      <section>
        <h2>{tr('Какие темы сотрудник может поставить себе')}</h2>
        <Allowed />
        <small className="hint">{tr('Выбирают их в личном кабинете. Светлую или тёмную каждый ставит на своём устройстве сам.')}</small>
      </section>
      <ChoiceGroupList group="clients" only={(id) => id === 'clientSkin'} title={tr('Страницы для клиентов')} />
    </div>
  );
}
