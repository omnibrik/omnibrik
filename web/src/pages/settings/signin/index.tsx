// «Настройки → Вход»: способы второго шага, правила ролей, сеанс, восстановление пароля и сервис SMS.
import { useState, type FormEvent } from 'react';
import { count } from '@crm/shared/plural';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { CODE_KINDS, NO_RULE, WAYS, type RoleRule, type SigninPage, type SigninSettings, type WayKind } from '@crm/shared/signin';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, useSend } from '../../../app/api';
import { Chips, Dialog, Empty, Loading, Select, Toggle } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import '../../people/people.css';
import './signin.css';
import { SmsForm } from './SmsForm';

const DAYS = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')];
type Role = SigninPage['roles'][number];
const dateText = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA');

function summary(r: RoleRule, role: Role): string {
  const out: string[] = [];
  if (r.second) out.push(`${r.since ? tr('Второй шаг с {date}', { date: dateText(r.since) }) : tr('Второй шаг обязателен')}, ${tr('настроили {ready} из {people}', { ready: role.ready, people: role.people })}`);
  if (!role.admin && r.ips.length) out.push(tr('только из {n} {n|сети|сетей|сетей}', { n: r.ips.length }));
  if (!role.admin && r.hours) out.push(tr('с {from} до {to}: {days}', { from: r.hours.from, to: r.hours.to, days: r.hours.days.map((d) => tr(DAYS[d - 1])).join(', ') }));
  return out.join('; ') || tr('Без требований');
}

function RuleDialog({ role, page, onClose }: { role: Role; page: SigninPage; onClose: () => void }) {
  const [r, setR] = useState<RoleRule>(page.settings.rules[role.id] ?? NO_RULE);
  const [ips, setIps] = useState(r.ips.join('\n'));
  const set = (patch: Partial<RoleRule>) => setR({ ...r, ...patch });
  const rule = { ...r, ips: ips.split(/[\s,;]+/).filter(Boolean) };
  const save = useSend(() => api.put('/settings/signin', { rules: { ...page.settings.rules, [role.id]: rule } }), { refresh: ['/settings/signin', '/me'], done: tr('Сохранено'), onDone: onClose });
  const wrong = Object.entries(save.error?.fields ?? {});
  const error = (part: string) => wrong.filter(([k]) => k.includes(`.${part}`)).slice(0, 1).map(([k, text]) => <small key={k} className="form-error" role="alert">{text}</small>);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Вход: {role}', { role: role.name })}>
      <form className="signin" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Toggle on={r.second} onChange={(second) => set({ second, since: second && !role.admin ? inDays(14) : null })}>{tr('Второй шаг обязателен')}</Toggle>
        {r.second && (
          <label className="input-field">
            <span>{tr('С какого дня')}</span>
            <input type="date" max={LAST_DAY} className="input" value={r.since ?? ''} onChange={(e) => set({ since: e.target.value || null })} />
            <small className="hint">{r.since ? tr('До этого дня люди работают как обычно, а система напоминает настроить второй шаг.') : tr('Дата не указана: второй шаг понадобится сразу. Кто его ещё не настроил, сделает это при следующем действии.')}</small>
            {error('since')}
          </label>
        )}
        {role.admin ? <p className="hint">{tr('Сети и часы администратора не ограничиваются, чтобы ошибка в настройке не закрыла систему всем.')}</p> : (
          <>
            <label className="input-field">
              <span>{tr('Откуда можно войти')}</span>
              <textarea className="input" rows={2} placeholder={tr('Отовсюду')} value={ips} onChange={(e) => setIps(e.target.value)} aria-invalid={error('ips').length > 0 || undefined} />
              <small className="hint">{tr('По одному адресу или сети в строке, например 203.0.113.0/24. Сейчас вы сами открыли систему с адреса {ip}.', { ip: page.ip })}</small>
              {error('ips')}
            </label>
            <Toggle on={!!r.hours} onChange={(on) => set({ hours: on ? { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' } : null })}>{tr('Входить только в заданные часы')}</Toggle>
            {r.hours && (
              <>
                <Chips options={weekOrder().map((n) => ({ value: String(n), label: tr(DAYS[n - 1]) }))} value={r.hours.days.map(String)} onChange={(v) => set({ hours: { ...r.hours!, days: v.map(Number) } })} />
                <div className="pair">
                  <label className="input-field"><span>{tr('С')}</span><input type="time" className="input" required value={r.hours.from} onChange={(e) => set({ hours: { ...r.hours!, from: e.target.value } })} /></label>
                  <label className="input-field"><span>{tr('До')}</span><input type="time" className="input" required value={r.hours.to} onChange={(e) => set({ hours: { ...r.hours!, to: e.target.value } })} /></label>
                </div>
                <small className="hint">{tr('По часовому поясу компании: {zone}. Если конец раньше начала, смена заканчивается на следующий день. Когда время выйдет, открытый сеанс тоже остановится.', { zone: page.timezone.replaceAll('_', ' ') })}</small>
                {error('hours')}
              </>
            )}
          </>
        )}
        {save.error && !wrong.length && <p className="form-error" role="alert">{save.error.message}</p>}
        <button className="btn primary" disabled={save.isPending || r.hours?.days.length === 0}>{tr('Сохранить')}</button>
      </form>
    </Dialog>
  );
}

const IDLE = [15, 30, 60, 240, 720, 1440, 10_080];
const idleText = (m: number) => (m < 60 ? count(m, ['минута', 'минуты', 'минут']) : m < 1440 ? count(m / 60, ['час', 'часа', 'часов']) : count(m / 1440, ['день', 'дня', 'дней']));
const daysText = (n: number) => count(n, ['день', 'дня', 'дней']);
/** Готовые значения и то, что сейчас стоит, даже если его задали документом. */
const choices = (list: number[], now: number, text: (n: number) => string) => [...new Set([...list, now])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: text(n) }));

export default function Signin() {
  const { data, error } = useGet<SigninPage>('/settings/signin');
  const [role, setRole] = useState<Role | null>(null);
  const save = useSend((patch: Partial<SigninSettings>) => api.put('/settings/signin', patch), { refresh: ['/settings/signin', '/signin', '/me'], done: tr('Сохранено') });
  if (error) return <Empty title={tr('Настройки входа не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const s = data.settings;
  const admin = data.roles.find((r) => r.admin);
  const toggle = <T extends string>(list: T[], x: T, on: boolean) => (on ? [...list, x] : list.filter((y) => y !== x));
  const why = (kind: WayKind) => data.ways.find((w) => w.kind === kind)?.why ?? null;
  const failed = save.error && Object.keys(save.error.fields).length > 0 && <p className="form-error" role="alert">{save.error.message}</p>;
  return (
    <div className="settings-parts signin">
      {admin && !s.rules[admin.id]?.second && (
        <section className="signin-start">
          <h2>{tr('Начните с администраторов')}</h2>
          <p>{tr('Их вход открывает всё, поэтому защитите его первым. Система включит приложение с кодами и ключи входа и сразу попросит вас настроить свой. Остальных это не коснётся.')}</p>
          <button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate({ ways: [...new Set<WayKind>([...s.ways, 'app', ...(why('key') ? [] : ['key' as const])])], rules: { ...s.rules, [admin.id]: { ...NO_RULE, ...s.rules[admin.id], second: true, since: null } } })}>{tr('Включить для администраторов')}</button>
        </section>
      )}

      <section>
        <h2>{tr('Способы второго шага')}</h2>
        <p className="hint">{tr('После пароля система попросит ещё одно подтверждение. Каждый сам выбирает удобный способ из включённых.')}</p>
        {failed}
        <div className="way-list">
          {data.ways.map(({ kind, why: reason }) => (
            <Toggle key={kind} on={s.ways.includes(kind)} onChange={(on) => save.mutate({ ways: toggle(s.ways, kind, on) })}>
              {tr(WAYS[kind].name)}<small>{tr(WAYS[kind].about)}</small>{reason && <small className="way-why">{s.ways.includes(kind) ? tr('Пока не предлагается. {why}', { why: reason }) : reason}</small>}
            </Toggle>
          ))}
          <Toggle on={s.keyLogin} onChange={(keyLogin) => save.mutate({ keyLogin })}>
            {tr('Входить ключом без пароля')}<small>{tr('Ключ сам проверяет лицо, палец или код устройства, поэтому заменяет и пароль, и второй шаг.')}</small>{s.keyLogin && !s.ways.includes('key') && <small className="way-why">{tr('Заработает, когда включите «Ключ входа» выше')}</small>}
          </Toggle>
        </div>
      </section>

      <section>
        <h2>{tr('Правила ролей')}</h2>
        <p className="hint">{tr('Если у человека несколько ролей, действуют требования каждой.')}</p>
        <div className="panel">
          {data.roles.map((r) => (
            <button key={r.id} type="button" className="plain-row" onClick={() => setRole(r)}>
              <i className="dot" data-color={r.color} />
              <span><b>{r.name}</b><small>{summary(s.rules[r.id] ?? NO_RULE, r)}</small></span>
              <span className="link">{tr('Изменить')}</span>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2>{tr('Сеанс')}</h2>
        <div className="form">
          <div className="input-field"><span>{tr('Выход без действий')}</span><Select label={tr('Выход без действий')} value={String(s.idleMinutes)} options={choices(IDLE, s.idleMinutes, idleText)} onChange={(v) => save.mutate({ idleMinutes: Number(v) })} /><small className="hint">{tr('Через сколько система попросит войти снова, если человек ничего не делает')}</small></div>
          <div className="input-field"><span>{tr('Самый долгий сеанс')}</span><Select label={tr('Самый долгий сеанс')} value={String(s.sessionDays)} options={choices([1, 7, 14, 30, 90], s.sessionDays, daysText)} onChange={(v) => save.mutate({ sessionDays: Number(v) })} /></div>
          <div className="input-field"><span>{tr('Помнить устройство')}</span><Select label={tr('Помнить устройство')} value={String(s.rememberDays)} options={choices([0, 7, 14, 30, 90], s.rememberDays, (n) => (n ? daysText(n) : tr('Не помнить')))} onChange={(v) => save.mutate({ rememberDays: Number(v) })} /><small className="hint">{tr('Человек может отметить свой компьютер, и второй шаг на нём не понадобится столько дней')}</small></div>
        </div>
      </section>

      <section>
        <h2>{tr('Если забыли пароль')}</h2>
        <p className="hint">{tr('Сотрудник получит код на адрес, который сам подтвердил раньше. Второй шаг при этом остаётся нужен. Если всё выключено, пароль сбрасывает администратор.')}</p>
        <div className="way-list">
          {CODE_KINDS.filter((kind) => data.ways.some((w) => w.kind === kind)).map((kind) => (
            <Toggle key={kind} on={s.recovery.includes(kind)} onChange={(on) => save.mutate({ recovery: toggle(s.recovery, kind, on) })}>{tr(WAYS[kind].name)}{why(kind) && <small className="way-why">{why(kind)}</small>}</Toggle>
          ))}
        </div>
      </section>

      <ChoiceGroupList group="signin" title={tr('Правила входа и прав')} />
      <SmsForm key={JSON.stringify(s.sms)} saved={s.sms} />
      {role && <RuleDialog key={role.id} role={role} page={data} onClose={() => setRole(null)} />}
    </div>
  );
}
