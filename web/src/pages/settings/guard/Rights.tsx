// «Открывать скрытое» и предел просмотров роли в одной базе. Одинаково в правах роли и в доступе к базе.
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { mark, tr } from '@crm/shared/i18n';
import { VIEW_KINDS, type BaseGrant, type Scope, type ViewKind, type ViewLimits } from '@crm/shared/rights';
import { Dialog, Select } from '../../../ui/kit';
import './rights.css';

const REVEALS: Record<Scope, string> = { none: mark('Никому'), own: mark('В своих строках'), team: mark('В строках своей команды'), all: mark('Во всех строках') };
const RANK: Scope[] = ['none', 'own', 'team', 'all'];
const KINDS = Object.keys(VIEW_KINDS) as ViewKind[];
const ABOUT: Record<ViewKind, string> = {
  list: mark('Одна и та же строка считается раз в день, поэтому прокрутка туда и обратно предел не тратит'),
  card: mark('Карточка считается раз в день, сколько бы её ни открывали'),
  reveal: mark('Считается каждое открытие и каждое копирование'),
};
type Guard = Pick<BaseGrant, 'reveal' | 'limits'>;
type Typed = Record<ViewKind, { hour: string; day: string }>;

const typed = (l: ViewLimits | undefined): Typed => Object.fromEntries(KINDS.map((k) => [k, { hour: String(l?.[k]?.hour ?? ''), day: String(l?.[k]?.day ?? '') }])) as Typed;
const number = (s: string): number | null => (/^\d+$/.test(s.trim()) && Number(s) > 0 ? Math.min(Number(s), 1_000_000) : null);

/** Коротко: что настроено. */
export function guardText(g: Guard): string {
  const n = KINDS.filter((k) => g.limits?.[k]?.hour || g.limits?.[k]?.day).length;
  const reveal = g.reveal && g.reveal !== 'none' ? tr({ own: tr('Скрытое: свои'), team: tr('Скрытое: команды'), all: tr('Скрытое: все') }[g.reveal]) : '';
  return [reveal, n ? (reveal ? tr('предел') : tr('Предел')) : ''].filter(Boolean).join(', ') || tr('Обычная');
}

export function GuardButton({ role, base, grant, disabled, onSave }: { role: string; base: string; grant: BaseGrant; disabled?: boolean; onSave: (g: Guard) => void }) {
  const [open, setOpen] = useState(false);
  const [reveal, setReveal] = useState<Scope>('none');
  const [limits, setLimits] = useState<Typed>(typed(undefined));
  const start = () => {
    setReveal(grant.reveal ?? 'none');
    setLimits(typed(grant.limits));
    setOpen(true);
  };
  const wrong = KINDS.some((k) => (['hour', 'day'] as const).some((s) => limits[k][s].trim() && number(limits[k][s]) === null));
  const save = () => {
    const next = Object.fromEntries(KINDS.flatMap((k) => {
      const [hour, day] = [number(limits[k].hour), number(limits[k].day)];
      return hour || day ? [[k, { hour, day }]] : [];
    }));
    onSave({ reveal, limits: next });
    setOpen(false);
  };
  return (
    <>
      <button type="button" className="btn small" disabled={disabled} aria-label={tr('{role}, {base}: защита', { role, base })} onClick={start}><ShieldCheck size={14} /> {guardText(grant)}</button>
      <Dialog wide open={open} onOpenChange={setOpen} title={tr('Защита данных: {role}', { role })} about={base}>
        <form className="form" onSubmit={(e) => { e.preventDefault(); if (!wrong) save(); }}>
          <div className="input-field">
            <span>{tr('Открывать скрытое')}</span>
            <Select label={tr('Открывать скрытое')} value={reveal} options={RANK.filter((s) => s === reveal || RANK.indexOf(s) <= RANK.indexOf(grant.view)).map((s) => ({ value: s, label: tr(REVEALS[s]) }))} onChange={setReveal} />
            <small className="hint">{tr('Секреты и скрытая часть телефона, почты и текста открываются кнопкой, и каждое открытие попадает в журнал. Без этого права по скрытому нельзя искать по части, упорядочивать и сравнивать.')}</small>
          </div>
          <fieldset className="guard-limits">
            <legend>{tr('Предел просмотров на одного сотрудника')}</legend>
            <div className="guard-limits-head" aria-hidden="true"><span /><span>{tr('За час')}</span><span>{tr('За день')}</span></div>
            {KINDS.map((k) => (
              <div key={k} className="guard-limits-row">
                <span>{tr(VIEW_KINDS[k])}<small className="hint">{tr(ABOUT[k])}</small></span>
                {(['hour', 'day'] as const).map((s) => (
                  <input key={s} className="input" inputMode="numeric" placeholder={tr('Без предела')} aria-label={`${tr(VIEW_KINDS[k])}, ${s === 'hour' ? tr('за час') : tr('за день')}`} value={limits[k][s]}
                    aria-invalid={(limits[k][s].trim() !== '' && number(limits[k][s]) === null) || undefined} onChange={(e) => setLimits({ ...limits, [k]: { ...limits[k], [s]: e.target.value } })} />
                ))}
              </div>
            ))}
            <small className="hint">{tr('Когда предел достигнут, руководитель и администратор получат уведомление и смогут поднять его на сегодня. Если ролей несколько, действует самый широкий предел, а роль без предела его снимает.')}</small>
          </fieldset>
          {wrong && <p className="form-error" role="alert">{tr('Напишите целое число больше нуля или оставьте поле пустым')}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setOpen(false)}>{tr('Отмена')}</button>
            <button type="submit" className="btn primary" disabled={wrong}>{tr('Сохранить')}</button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
