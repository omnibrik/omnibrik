// Что разрешено агенту. Одно и то же видно при подключении, на странице «Агент просит доступ» и потом в карточке.
import { mark, tr } from '@crm/shared/i18n';
import { EXTRAS, reaches, widestLevel, type Extra, type KeyRights, type ScopeView } from '@crm/shared/operations';
import { useCan } from '../../../app/session';
import { Toggle } from '../../../ui/kit';
import { Note, RightsEditor, rightsText } from '../api/parts';
import { AccessKind, FullRights, fullText, useMayFull } from './Full';

/** Сразу включено только устройство системы: людей, строк и сумм агент не видит, пока владелец не решит иначе. */
export const startRights = (): KeyRights => ({ scopes: { config: { '*': 'write' } }, extras: [] });

const dataOf = (rights: KeyRights): KeyRights['scopes'] => Object.fromEntries(Object.entries(rights.scopes).filter(([id]) => id !== 'config'));
export const seesData = (rights: KeyRights): boolean => Object.keys(dataOf(rights)).some((id) => widestLevel(rights, id) !== 'none');
const buildsNow = (rights: KeyRights): boolean => reaches(widestLevel(rights, 'config'), 'write');

const DOES = { publish: mark('публикует процессы'), roles: mark('меняет роли и права'), code: mark('добавляет код') };
/** Что подключение может, одной-двумя строками. */
export function agentText(rights: KeyRights, scopes: ScopeView[]): string {
  if (rights.place) return tr('Только пробная копия. {what}', { what: agentText({ ...rights, place: undefined }, scopes) });
  if (rights.full && (!rights.full.until || new Date(rights.full.until) > new Date())) return fullText(rights.full);
  const does = [buildsNow(rights) ? tr('Настраивает систему') : tr('Смотрит устройство системы'), ...(['publish', 'roles', 'code'] as const).filter((x) => rights.extras.includes(x)).map((x) => tr(DOES[x]))].join(', ');
  const data = seesData(rights) ? rightsText({ ...rights, scopes: dataOf(rights) }, scopes) : tr('Данных не видит');
  return `${does}. ${seesData(rights) && rights.extras.includes('personal') ? tr('{what}, и личные поля', { what: data }) : data}`;
}

/** own: агент работает от имени того, кто сейчас смотрит, а не сотрудника-агента. */
export function AgentRights({ rights, scopes, extras, own, onChange }: { rights: KeyRights; scopes: ScopeView[]; extras: Extra[]; own: boolean; onChange: (rights: KeyRights) => void }) {
  const mayFull = useMayFull(own);
  const mayCopy = useCan('sandbox');
  const caps = { personal: useCan('personal'), roles: useCan('roles'), code: useCan('code'), publish: true, secrets: false };
  const builds = buildsNow(rights);
  const open = seesData(rights);
  const place = rights.place && { place: rights.place };
  const setBuilds = (on: boolean) => onChange({ ...place, scopes: { ...rights.scopes, config: { '*': on ? 'write' : 'read' } }, extras: on ? rights.extras : rights.extras.filter((x) => !['publish', 'roles', 'code'].includes(x)) });
  const flip = (x: Extra, on: boolean) => onChange({ ...rights, extras: on ? [...rights.extras, x] : rights.extras.filter((y) => y !== x) });
  const has = (x: Extra) => rights.extras.includes(x) || (extras.includes(x) && caps[x]);
  const setData = (on: boolean) => onChange(on
    ? { ...rights, scopes: { ...rights.scopes, bases: { '*': 'read' }, processes: { '*': 'read' }, reports: { '*': 'read' } } }
    : { ...place, scopes: { config: rights.scopes.config ?? { '*': 'read' } }, extras: rights.extras.filter((x) => x !== 'personal' && x !== 'secrets') });
  const extra = (x: Extra, text: string) => has(x) && <Toggle on={rights.extras.includes(x)} onChange={(on) => flip(x, on)}>{tr(EXTRAS[x].name)}<small>{text}</small></Toggle>;
  const { full } = rights;
  const where = (mayCopy || rights.place) && (
    <section>
      <div className="api-extras">
        <Toggle on={!!rights.place} onChange={(on) => { const { place: _, ...rest } = rights; onChange(on ? { ...rest, place: 'copy' } : rest); }}>{tr('Только пробная копия')}<small>{tr('Агент работает в копии системы, а рабочую не видит и не меняет. Сделанное переносите вы: «Настройки», «Пробная копия»')}</small></Toggle>
      </div>
    </section>
  );
  if (mayFull && full) return <div className="agent-rights">{where}<AccessKind rights={rights} onChange={onChange} /><FullRights rights={{ ...rights, full }} onChange={onChange} /></div>;
  return (
    <div className="agent-rights">
      {where}
      {mayFull && <AccessKind rights={rights} onChange={onChange} />}
      <section>
        <h3>{tr('Устройство системы')}</h3>
        <p className="hint">{tr('Какие есть базы, поля, роли и процессы, агент видит всегда: без этого он не поймёт, с чем работает.')}</p>
        <div className="api-extras">
          <Toggle on={builds} onChange={setBuilds}>{tr('Настраивать')}<small>{tr('Создавать и менять базы, процессы, отчёты и меню. Процессы остаются черновиками, каждое изменение можно вернуть')}</small></Toggle>
          {builds && extra('publish', tr('Готовый черновик сразу станет работающей версией. Без этого публикуете вы'))}
          {builds && extra('roles', tr('Кто что видит и может в системе'))}
          {builds && extra('code', tr('Шаги с кодом на JavaScript в процессах и калькуляторах'))}
        </div>
      </section>
      <section>
        <h3>{tr('Данные')}</h3>
        <div className="api-extras">
          <Toggle on={open} onChange={setData}>{tr('Открыть данные')}<small>{tr('Строки баз, заявки, отчёты, переписка. Без этого агент не видит ни строк, ни имён, ни сумм')}</small></Toggle>
        </div>
        {open && (
          <>
            <Note kind="warn">{tr('Всё, что агент прочитает, уйдёт поставщику его ИИ. Откройте только то, что нужно для работы.')}</Note>
            <RightsEditor rights={rights} scopes={scopes.filter((s) => s.id !== 'config')} onChange={onChange} />
            {has('personal') && (
              <div className="api-extras">
                <Toggle on={rights.extras.includes('personal')} onChange={(on) => flip('personal', on)}>{tr('И личные поля')}<small>{tr('Поля с отметкой «Личное»: телефоны, документы, адреса. Они тоже уйдут поставщику ИИ')}</small></Toggle>
              </div>
            )}
          </>
        )}
      </section>
      <p className="hint">{tr('Насовсем удалить, потерять значения или выплатить деньги агент сам не может: он готовит кнопку, а нажимаете вы.')}</p>
    </div>
  );
}
