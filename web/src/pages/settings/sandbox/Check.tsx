// Проверить: войти под любой ролью, перевести часы, посмотреть, что ушло бы наружу. Одно и то же видно в настройках и в самой копии.
import { useState } from 'react';
import { locale, mark, tr } from '@crm/shared/i18n';
import type { CopyInside, CopyPerson } from '@crm/shared/sandbox';
import { api, refresh, useGet, useSend } from '../../../app/api';
import { enterCopy, inCopy } from '../../../app/place';
import { Empty, Loading, Picker } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Sent } from './Sent';

export const JUMPS: [hours: number, name: string][] = [[1, mark('час')], [24, mark('день')], [72, mark('3 дня')], [168, mark('неделя')], [720, mark('30 дней')]];

/** Открывает копию под этим сотрудником. */
export function useEnter() {
  const [busy, setBusy] = useState(false);
  return {
    busy,
    enter: (userId: string | null) => {
      setBusy(true);
      enterCopy(userId).catch((e: Error) => {
        setBusy(false);
        say(e.message);
      });
    },
  };
}
export function useJump() {
  return useSend((hours: number) => api.post<{ shift: number }>('/copy/time', { hours }), {
    done: tr('Часы копии переведены'),
    // Внутри копии «сегодня» и «осталось» уже нарисованы по прежним часам, поэтому страница открывается заново.
    onDone: () => (inCopy ? location.reload() : void refresh('/copy')),
  });
}
/** Который час в копии. Внутри неё часы страницы уже переведены. */
export const copyTime = (shift: number): string => new Date(Date.now() + (inCopy ? 0 : shift)).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** По одному сотруднику на роль: проверить глазами джуна, руководителя, финансиста. */
export function byRole(people: CopyPerson[]): { role: string; person: CopyPerson }[] {
  const roles = [...new Set(people.flatMap((p) => p.roles))];
  // Сначала тот, у кого эта роль единственная: у остальных видно больше, чем открывает она.
  return roles.map((role) => ({ role, person: people.find((p) => p.roles.length === 1 && p.roles[0] === role) ?? people.find((p) => p.roles.includes(role))! }));
}

export function Check() {
  const { data, error } = useGet<CopyInside>('/copy/inside');
  const { enter, busy } = useEnter();
  const jump = useJump();
  if (error) return <Empty title={tr('Копия не отвечает')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <div className="copy-check">
      <section className="copy-part">
        <h2>{tr('Войти как')}</h2>
        <p className="hint">{tr('Копия откроется так, как её видит этот сотрудник. Имена в ней заменены на роль и номер.')}</p>
        <div className="chips">{byRole(data.people).map(({ role, person }) => <button key={role} type="button" className="chip" disabled={busy} title={person.name} onClick={() => enter(person.id)}>{role}</button>)}</div>
        <Picker label={tr('Любой сотрудник')} placeholder={tr('Или выберите сотрудника')} value={[]} options={data.people.map((p) => ({ value: p.id, label: p.name, hint: [p.roles.join(', '), p.team].filter(Boolean).join(' · ') }))} onChange={([id]) => id && enter(id)} />
      </section>
      <section className="copy-part">
        <h2>{tr('Прошло времени')}</h2>
        <p className="hint">{tr('Сейчас в копии {when}. Переведите часы вперёд: сработают сроки, напоминания и расписания. Назад часы не идут.', { when: copyTime(data.shift) })}</p>
        <div className="chips">{JUMPS.map(([hours, name]) => <button key={hours} type="button" className="chip" disabled={jump.isPending} onClick={() => jump.mutate(hours)}>+ {tr(name)}</button>)}</div>
      </section>
      <Sent inside={data} />
    </div>
  );
}
