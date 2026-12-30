// Кому открыто: всем или выбранным ролям и командам. Общее для объявлений и разделов базы знаний.
import { tr } from '@crm/shared/i18n';
import { EVERYONE, NOBODY, type Audience } from '@crm/shared/company';
import { useDirectory, type DirectoryView } from '../../app/session';
import { Picker, Segmented } from '../../ui/kit';

export function audienceText(a: Audience, d: DirectoryView): string {
  if (a.everyone) return tr('Все');
  const names = [...a.roles.map((r) => d.role(r)?.name), ...a.teams.map((t) => d.team(t)?.name)].filter(Boolean);
  return names.length ? names.join(', ') : tr('Никто');
}
export function RolesAndTeams({ value, onChange, teams }: { value: Audience; onChange: (a: Audience) => void; /** Только эти команды; ролей тогда нет. */ teams?: string[] }) {
  const d = useDirectory();
  const list = teams ? d.teams.filter((t) => teams.includes(t.id)) : d.teams;
  return (
    <div className="aud">
      {!teams && <Picker multiple label={tr('Роли')} placeholder={tr('Роли не выбраны')} value={value.roles} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={(roles) => onChange({ ...value, everyone: false, roles })} />}
      <Picker multiple label={tr('Команды')} placeholder={tr('Команды не выбраны')} value={value.teams} options={list.map((t) => ({ value: t.id, label: t.name }))} onChange={(next) => onChange({ ...value, everyone: false, teams: next })} />
    </div>
  );
}
export function AudiencePick({ label, value, onChange, all = true, teams }: { label: string; value: Audience; onChange: (a: Audience) => void; /** Можно ли выбрать «Все». */ all?: boolean; teams?: string[] }) {
  return (
    <>
      {all && <Segmented label={label} value={value.everyone ? 'all' : 'some'} onChange={(v) => onChange(v === 'all' ? EVERYONE : NOBODY)} options={[{ value: 'all', label: tr('Все') }, { value: 'some', label: tr('Роли и команды') }]} />}
      {!value.everyone && <RolesAndTeams value={value} onChange={onChange} teams={teams} />}
    </>
  );
}
