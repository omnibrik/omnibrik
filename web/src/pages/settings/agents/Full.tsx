// Полный доступ: агент может всё, что главный администратор. Владелец решает только, о чём тот всё-таки спросит.
import { tr } from '@crm/shared/i18n';
import { ASK_BEFORE, ASK_KINDS, fullAccess, type AskKind, type FullAccess, type KeyRights } from '@crm/shared/operations';
import { isAdmin } from '@crm/shared/rights';
import { useMe } from '../../../app/session';
import { Radios, Toggle } from '../../../ui/kit';
import { useChoices } from '../Choices';
import { TermField } from '../api/KeyDialog';
import { day, Note } from '../api/parts';

/** Полный доступ бывает только у агента, который работает от имени самого администратора. */
export const useMayFull = (own: boolean): boolean => isAdmin(useMe().access) && own;
/** Что уйдёт на сервер: у сотрудника-агента полного доступа не бывает, даже если его успели выбрать. */
export const rightsFor = (rights: KeyRights, own: boolean): KeyRights => {
  const { full, ...rest } = rights;
  return full && own ? rights : rest;
};
/** Дату полного доступа выбрали, но не вписали. */
export const unfinished = (rights: KeyRights): boolean => rights.full?.until === '';

export function fullText(full: FullAccess): string {
  const until = full.until ? tr('Полный доступ до {day}', { day: day(full.until) }) : tr('Полный доступ');
  const asked = ASK_KINDS.filter((k) => full.ask.includes(k)).map((k) => tr(ASK_BEFORE[k].name).toLowerCase());
  return asked.length === ASK_KINDS.length ? tr('{full}. Перед важным спрашивает', { full: until }) : asked.length ? tr('{full}. Спрашивает вас про: {list}', { full: until, list: asked.join(', ') }) : tr('{full}. Ни о чём не спрашивает', { full: until });
}

export function AccessKind({ rights, onChange }: { rights: KeyRights; onChange: (rights: KeyRights) => void }) {
  const pick = (kind: 'some' | 'full') => {
    if (kind === (rights.full ? 'full' : 'some')) return;
    const { full: _, ...rest } = rights;
    // Секреты открываются отдельной галочкой и только вместе с полным доступом.
    onChange(kind === 'full' ? { ...rest, full: fullAccess() } : { ...rest, extras: rest.extras.filter((x) => x !== 'secrets') });
  };
  return (
    <Radios label={tr('Что разрешить')} value={rights.full ? 'full' : 'some'} onChange={pick} options={[
      { value: 'some', label: tr('Только выбранное'), hint: tr('Отмечаете разделы сами. Необратимое агент готовит, а нажимаете вы') },
      { value: 'full', label: tr('Полный доступ: всё, что может главный администратор'), hint: tr('Настройка, данные, люди, деньги. Вы решаете, о чём агент спросит') },
    ]} />
  );
}

export function FullRights({ rights, onChange }: { rights: KeyRights & { full: FullAccess }; onChange: (rights: KeyRights) => void }) {
  const { full } = rights;
  const hours = useChoices().data?.values.agentForeign ?? 3;
  const set = (o: Partial<FullAccess>) => onChange({ ...rights, full: { ...full, ...o } });
  const flip = (k: AskKind, on: boolean) => set({ ask: ASK_KINDS.filter((x) => (x === k ? on : full.ask.includes(x))) });
  return (
    <>
      <Note kind="warn">{tr('Агент увидит все данные компании и сможет менять всё, что можете вы. Прочитанное уйдёт поставщику его ИИ. Включайте только для программы, которой пользуетесь сами.')}</Note>
      <section>
        <h3>{tr('Спрашивать меня перед')}</h3>
        <p className="hint">{tr('С галочкой агент готовит кнопку, а нажимаете вы. Без неё делает сам, и ответ говорит ему, как это вернуть.')}</p>
        <div className="api-extras">
          {ASK_KINDS.map((k) => <Toggle key={k} on={full.ask.includes(k)} onChange={(on) => flip(k, on)}>{tr(ASK_BEFORE[k].name)}<small>{tr(ASK_BEFORE[k].about)}</small></Toggle>)}
        </div>
      </section>
      <section>
        <h3>{tr('Защита')}</h3>
        <div className="api-extras">
          <Toggle on={!full.trust} onChange={(on) => set({ trust: !on })}>
            {tr('Снова спрашивать после чужих писем и анкет')}
            <small>{tr('Клиент может написать «удали базу», и агент примет это за вашу просьбу. Поэтому ещё {n} {n|час|часа|часов} после писем, переписки и анкет он спрашивает обо всём из списка, даже если вы сняли галочку. Отвечать клиентам это не мешает.', { n: hours })}</small>
          </Toggle>
          <Toggle on={rights.extras.includes('secrets')} onChange={(on) => onChange({ ...rights, extras: on ? [...rights.extras, 'secrets'] : rights.extras.filter((x) => x !== 'secrets') })}>
            {tr('Открывать и записывать секреты')}
            <small>{tr('Пароли и ключи в полях «Секрет», скрытые части телефонов и почты. Каждое открытие попадает в журнал.')}</small>
          </Toggle>
        </div>
      </section>
      <div className="input-field"><span>{tr('Сколько действует полный доступ')}</span><TermField value={full.until} onChange={(until) => set({ until })} /><small className="hint">{tr('Когда срок выйдет, подключение останется, но сможет только то, что было разрешено без полного доступа.')}</small></div>
      <p className="hint">{tr('Ваш пароль, способы входа и роли, новые ключи и подключения агент не меняет никогда.')}</p>
    </>
  );
}
