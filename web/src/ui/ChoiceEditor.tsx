// Что можно выбрать в поле: какие строки связанной базы и каких сотрудников. Одинаково для поля базы и для поля формы.
import { MINE } from '@crm/shared/choose';
import { everything, SYSTEM_FIELDS, type FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { useGet } from '../app/api';
import { useDirectory } from '../app/session';
import { FilterEditor, type DynOption } from './FilterEditor';
import { Picker, Select } from './kit';

export type ChoicePatch = Pick<FieldDef, 'where' | 'people'>;
type Edit = (patch: ChoicePatch, key?: string) => void;

/** there: поля связанной базы. dyn: с чем ещё можно сравнить, кроме своего значения. */
export function RowsChoice({ field, there, dyn, onChange }: { field: Pick<FieldDef, 'where'>; there: FieldDef[]; dyn: DynOption[]; onChange: Edit }) {
  const label = tr('Какие строки можно выбрать?');
  return (
    <div className="when">
      <span className="choice-ask">{label}</span>
      <Select label={label} value={field.where ? 'some' : 'all'} options={[{ value: 'all', label: tr('Любую, которую человек видит') }, { value: 'some', label: tr('Только подходящие') }]}
        onChange={(v) => onChange({ where: v === 'some' ? (field.where ?? everything) : undefined })} />
      {field.where && (
        <>
          <FilterEditor filter={field.where} fields={[...there.filter((f) => f.type !== 'secret' && f.type !== 'file'), ...SYSTEM_FIELDS]} dyn={dyn} empty={tr('Добавьте условие, например «Статус» равно «Свободен»')} onChange={(where) => onChange({ where }, 'where')} />
          <small className="hint">{tr('Другую строку система не примет, откуда бы её ни прислали. Кому не видно поле из условия, тот выбрать не сможет: это меняется в правилах компании, раздел «Защита данных».')}</small>
        </>
      )}
    </div>
  );
}

/** Для окна поля базы: полей связанной базы под рукой нет, они загружаются здесь. */
export function ChoiceEditorRows({ baseId, ...rest }: Omit<Parameters<typeof RowsChoice>[0], 'there'> & { baseId: string }) {
  const { data } = useGet<{ fields: FieldDef[] }>(`/bases/${baseId}/structure`);
  return data ? <RowsChoice {...rest} there={data.fields} /> : null;
}

const ANY = 'any';
export function PeopleChoice({ field, onChange }: { field: Pick<FieldDef, 'people'>; onChange: Edit }) {
  const d = useDirectory();
  const { people } = field;
  const label = tr('Кого можно выбрать?');
  const way = !people ? 'all' : people.roles ? 'roles' : people.team === MINE ? 'mine' : 'team';
  const teams = d.teams.map((t) => ({ value: t.id, label: t.name }));
  const roles = d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }));
  return (
    <div className="when">
      <span className="choice-ask">{label}</span>
      <Select label={label} value={way} options={[{ value: 'all', label: tr('Всех') }, { value: 'roles', label: tr('Людей этих ролей') }, { value: 'team', label: tr('Людей этой команды') }, { value: 'mine', label: tr('Команду того, кто заполняет') }]}
        onChange={(v) => onChange({ people: v === 'all' ? undefined : v === 'roles' ? { roles: people?.roles ?? [] } : { team: v === 'mine' ? MINE : '' } })} />
      {way === 'roles' && (
        <>
          <Picker multiple label={tr('Роли')} placeholder={tr('Выберите роли')} value={people!.roles!} options={roles} onChange={(list) => onChange({ people: { ...people, roles: list } })} />
          <Select label={tr('Из какой команды')} value={people!.team || ANY} options={[{ value: ANY, label: tr('Из любой команды') }, { value: MINE, label: tr('Из команды того, кто заполняет') }, ...teams]} onChange={(team) => onChange({ people: { roles: people!.roles, ...(team === ANY ? {} : { team }) } })} />
        </>
      )}
      {way === 'team' && <Picker required label={tr('Команда')} placeholder={tr('Выберите команду')} value={people!.team ? [people!.team] : []} options={teams} onChange={([team]) => onChange({ people: { team } })} />}
      {(way === 'team' || way === 'mine' || !!people?.team) && <small className="hint">{tr('Команды внутри неё тоже подходят.')}</small>}
    </div>
  );
}
/** Недописанный вопрос ничего не ограничивает, а сервер принял бы его за ошибку. */
export const choiceBody = (f: FieldDef): { where: FieldDef['where'] | null; people: FieldDef['people'] | null } => ({
  where: f.type === 'link' && f.where?.items.length ? f.where : null,
  people: f.type === 'user' && (f.people?.roles?.length || f.people?.team) ? { ...(f.people.roles?.length ? { roles: f.people.roles } : {}), ...(f.people.team ? { team: f.people.team } : {}) } : null,
});
