// Сам кабинет: кто входит, что видит и как это выглядит.
import { ExternalLink, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import type { FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { FIRM_TALK, LETTERS, newPortalProcess, portalProblems, STAFF_MAY, STAFF_NAMES, type FirmTalk, type LetterReply, type PortalProcess, type PortalWay, type StaffMay, type StaffName } from '@crm/shared/portal';
import { useDirectory } from '../../../app/session';
import { IconButton, NumberField, Picker, Radios, Select, Toggle } from '../../../ui/kit';
import { Copy } from '../api/parts';
import { Fields } from './Fields';
import type { PartProps } from './index';
import { ProcessDialog } from './ProcessDialog';
import { Risk } from './Risk';

const NONE = '-';
/** Менять клиент может только простые поля. То же правило проверяет сервер. */
const simple = (f: FieldDef) => !['user', 'team', 'link', 'formula', 'rollup', 'lookup', 'secret'].includes(f.type) && !f.pick && !f.slot && !f.stay;
const pickFrom = <T extends string>(o: Record<T, string>) => (Object.keys(o) as T[]).map((id) => ({ value: id, label: tr(o[id]) }));

export function Cabinet({ world, s, set, errors }: PartProps) {
  const d = useDirectory();
  const [open, setOpen] = useState<string | null>(null);
  const fields = d.base(s.baseId)?.fields ?? [];
  const locked = [s.emailField, s.phoneField, s.firmField, s.firmLead].filter((x): x is string => !!x);
  const masked = (id: string) => typeof fields.find((f) => f.id === id)?.mask === 'number';
  const problems = portalProblems(s, (id) => fields.find((f) => f.id === id)?.name, { required: fields.filter((f) => f.required).map((f) => f.id), locked });
  const field = (label: string, key: 'emailField' | 'phoneField' | 'firmField' | 'firmLead', types: string[], none: string, hint?: string) => (
    <div className="input-field">
      <span>{label}</span>
      <Select label={label} value={s[key] ?? NONE} options={[{ value: NONE, label: none }, ...fields.filter((f) => types.includes(f.type)).map((f) => ({ value: f.id, label: f.name }))]} onChange={(v) => set({ [key]: v === NONE ? null : v })} />
      {errors[key] ? <small className="form-error" role="alert">{errors[key]}</small> : hint && <small className="hint">{hint}</small>}
    </div>
  );
  const change = (baseId: string) => {
    const next = d.base(baseId)?.fields ?? [];
    const email = next.find((f) => f.type === 'email')?.id ?? null;
    set({ baseId, emailField: email, phoneField: next.find((f) => f.type === 'phone')?.id ?? null, firmField: null, firmLead: null, profile: [], processes: s.processes.map((p) => ({ ...p, by: null })), ways: email && !s.ways.length ? ['email'] : s.ways });
  };
  const put = (p: PortalProcess) => set({ processes: s.processes.some((x) => x.id === p.id) ? s.processes.map((x) => (x.id === p.id ? p : x)) : [...s.processes, p] });
  const about = (id: string) => world.processes.find((p) => p.id === id);
  const added = open ? s.processes.find((p) => p.id === open) : undefined;
  const fresh = (id: string): PortalProcess => ({ ...newPortalProcess(id), start: !!about(id)?.start, by: about(id)?.fields.find((f) => f.type === 'link' && f.linkBaseId === s.baseId)?.id ?? null });
  const words = (p: PortalProcess) => [p.start ? tr('создаёт сам') : tr('только видит'), p.fields.length ? tr('видно {n} {n|поле|поля|полей}', { n: p.fields.length }) : tr('поля не показаны'), ...(p.answers.length ? [tr('отвечает на {n} {n|шаг|шага|шагов}', { n: p.answers.length })] : []), ...(p.talk ? [tr('переписка')] : [])].join(', ');
  return (
    <div className="ps-parts">
      <section>
        <div className="panel ps-on">
          <Toggle on={s.on} onChange={(on) => set({ on })}><b>{tr('Кабинет работает')}</b><small>{tr('Пока он выключен, его адрес не отвечает никому.')}</small></Toggle>
          {problems.length > 0 && <ul className="ps-problems">{problems.map((x) => <li key={x}><TriangleAlert size={16} aria-hidden="true" /> <span>{x}</span></li>)}</ul>}
          {world.settings.on && <div className="ps-url"><code>{world.url}</code><Copy text={world.url} label={tr('Скопировать адрес')} /><a className="btn small" href="/portal" target="_blank" rel="noreferrer">{tr('Открыть')} <ExternalLink size={14} /></a></div>}
        </div>
      </section>

      <section>
        <h2>{tr('Кто входит')}</h2>
        <div className="form">
          <div className="input-field">
            <span>{tr('База клиентов')}</span>
            <Picker label={tr('База клиентов')} required value={s.baseId ? [s.baseId] : []} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={([id]) => id && id !== s.baseId && change(id)} />
            <small className="hint">{tr('Клиент кабинета это строка этой базы.')}</small>
          </div>
          {s.baseId && (
            <>
              <div className="ps-pair">
                {field(tr('Поле с почтой'), 'emailField', ['email'], tr('Нет такого поля'))}
                {field(tr('Поле с телефоном'), 'phoneField', ['phone'], tr('Нет такого поля'))}
              </div>
              <div className="input-field">
                <span>{tr('Чем входить')}</span>
                <div className="ps-toggles">
                  {world.ways.map((w) => (
                    <Toggle key={w.id} on={s.ways.includes(w.id)} onChange={(on) => set({ ways: world.ways.map((x) => x.id).filter((id): id is PortalWay => (id === w.id ? on : s.ways.includes(id))) })}>
                      {w.name}{!w.ready && <small className="ps-why">{{ email: tr('Сначала подключите ящик в разделе «Почта»'), sms: tr('Сначала подключите SMS в разделе «Вход»'), telegram: tr('Появится, когда в вашем боте для клиентов будет первая переписка') }[w.id]}</small>}
                    </Toggle>
                  ))}
                </div>
                <small className="hint">{tr('Пароля нет: каждый раз приходит новый код.')}</small>
              </div>
              <div className="input-field"><span>{tr('Кого пускать')}</span><Radios label={tr('Кого пускать')} value={s.signup} onChange={(signup) => set({ signup })} options={[{ value: 'invite', label: tr('Только приглашённых'), hint: tr('Пригласить можно из карточки строки в базе клиентов') }, { value: 'open', label: tr('Всех, кто подтвердит адрес'), hint: tr('Знакомый клиент попадёт в свою карточку, для нового появится строка в базе') }]} /></div>
              {field(tr('Общие заявки у людей одной фирмы'), 'firmField', ['link', 'text', 'list'], tr('Нет, каждый видит только своё'), s.firmField ? tr('Все, у кого это поле одинаковое, видят заявки друг друга. Менять его в кабинете нельзя.') : undefined)}
              {s.firmField && (
                <div className="ps-sub">
                  {field(tr('Кто видит заявки коллег'), 'firmLead', ['bool'], tr('Все люди фирмы'), tr('Можно выбрать поле «Да или нет»: тогда чужие заявки увидит только тот, у кого стоит «Да».'))}
                  <div className="input-field">
                    <span>{tr('Что ещё открыто в заявке коллеги')}</span>
                    <div className="ps-toggles">
                      <Toggle on={s.firm.act} onChange={(act) => set({ firm: { ...s.firm, act } })}>{tr('Отвечать на её шаги и отменять её')}</Toggle>
                      <Toggle on={s.firm.documents} onChange={(documents) => set({ firm: { ...s.firm, documents } })}>{tr('Документы')}</Toggle>
                      <Toggle on={s.firm.goods} onChange={(goods) => set({ firm: { ...s.firm, goods } })}>{tr('Купленные ключи и коды')}</Toggle>
                    </div>
                  </div>
                  {s.firm.goods && <Risk>{tr('Любой человек из фирмы откроет ключи и коды, которые купил его коллега.')}</Risk>}
                  <div className="input-field"><span>{tr('Переписка коллеги')}</span><Select<FirmTalk> label={tr('Переписка коллеги')} value={s.firm.talk} options={pickFrom(FIRM_TALK)} onChange={(talk) => set({ firm: { ...s.firm, talk } })} /></div>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <section>
        <h2>{tr('Заявки')}</h2>
        <p className="hint">{tr('Процессы, которые есть в кабинете. Остальных заявок клиент не видит.')}</p>
        {s.processes.length > 0 && (
          <div className="panel">
            {s.processes.map((p) => (
              <div key={p.id} className="ps-process">
                <button type="button" className="plain-row" disabled={!about(p.id)} onClick={() => setOpen(p.id)}><span><b>{p.name || about(p.id)?.name || tr('Процесс не опубликован')}</b><small>{about(p.id) ? words(p) : tr('Опубликуйте его или уберите отсюда')}</small></span>{about(p.id) && <span className="link">{tr('Изменить')}</span>}</button>
                <IconButton label={tr('Убрать из кабинета: {name}', { name: p.name || about(p.id)?.name || '' })} side="left" onClick={() => set({ processes: s.processes.filter((x) => x.id !== p.id) })}><X size={16} /></IconButton>
              </div>
            ))}
          </div>
        )}
        {errors.processes && <p className="form-error" role="alert">{errors.processes}</p>}
        {world.processes.some((p) => !s.processes.some((x) => x.id === p.id)) ? <Picker label={tr('Добавить процесс')} placeholder={tr('Добавить процесс')} value={[]} options={world.processes.filter((p) => !s.processes.some((x) => x.id === p.id)).map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => id && setOpen(id)} />
          : !world.processes.length && <p className="hint">{tr('Опубликованных процессов пока нет.')}</p>}
      </section>

      <section>
        <h2>{tr('Документы')}</h2>
        <p className="hint">{tr('Клиент видит документы, созданные по этим шаблонам для него или его заявки. Согласие он даёт на той же странице, что и по ссылке из письма.')}</p>
        {world.papers.length ? <Picker multiple label={tr('Шаблоны документов')} placeholder={tr('Документы не показываем')} value={s.papers} options={world.papers.map((p) => ({ value: p.id, label: p.name }))} onChange={(papers) => set({ papers })} /> : <p className="hint">{tr('Шаблонов документов пока нет.')} <Link href="/papers">{tr('Создать шаблон')}</Link></p>}
        {errors.papers && <p className="form-error" role="alert">{errors.papers}</p>}
      </section>

      {s.baseId && (
        <section>
          <h2>{tr('Карточка клиента')}</h2>
          <p className="hint">{tr('Что клиент видит о себе и что меняет сам. При самостоятельной регистрации система спросит поля, которые он может менять.')}</p>
          <Fields list={s.profile} all={fields.filter((f) => f.type !== 'secret').map((f) => ({ id: f.id, name: f.name, masked: masked(f.id) }))} may={(x) => !locked.includes(x.id) && x.show !== 'dots' && !(x.show === 'same' && masked(x.id)) && fields.some((f) => f.id === x.id && simple(f))} add={(id) => ({ id, name: '', show: 'same', edit: false })} onChange={(profile) => set({ profile: profile.map((x) => (x.edit && (x.show === 'dots' || (x.show === 'same' && masked(x.id))) ? { ...x, edit: false } : x)) })} />
          {s.profile.some((x) => x.show === 'full' && masked(x.id)) && <Risk>{tr('Поле закрыто точками даже у сотрудников, а клиент увидит его целиком.')}</Risk>}
          {errors.profile && <p className="form-error" role="alert">{errors.profile}</p>}
        </section>
      )}

      <section>
        <h2>{tr('Переписка')}</h2>
        <Toggle on={s.talk} onChange={(talk) => set({ talk })}>{tr('Общая переписка, не только внутри заявок')}</Toggle>
        <Toggle on={s.files} onChange={(files) => set({ files })}>{tr('Клиент может прикладывать файлы')}</Toggle>
        <div className="input-field"><span>{tr('Как подписан сотрудник')}</span><Radios<StaffName> label={tr('Как подписан сотрудник')} value={s.staff} options={(Object.keys(STAFF_NAMES) as StaffName[]).map((id) => ({ value: id, label: { name: tr('Именем'), role: tr('Названием роли'), hidden: tr('Одной подписью на всех') }[id], hint: { name: tr('Клиент увидит, кто ему отвечает и к кому он записан'), role: tr('Например, «Менеджер»'), hidden: tr('Имён сотрудников в кабинете и чате нет нигде') }[id] }))} onChange={(staff) => set({ staff })}
          extra={{ hidden: <input className="input" aria-label={tr('Подпись')} placeholder={tr('Поддержка')} maxLength={60} value={s.staffLabel} onChange={(e) => set({ staffLabel: e.target.value })} /> }} /></div>
      </section>

      <section>
        <h2>{tr('Письма клиенту')}</h2>
        <p className="hint">{tr('Уходят только тогда, когда клиента нет в кабинете.')}</p>
        <div className="input-field"><span>{tr('Когда клиенту ответили')}</span><Radios<LetterReply> label={tr('Когда клиенту ответили')} value={s.letters.reply} options={pickFrom(LETTERS)} onChange={(reply) => set({ letters: { ...s.letters, reply } })}
          extra={{ link: <div className="ps-line"><span>{tr('Не чаще одного письма за')}</span><NumberField label={tr('Не чаще одного письма за столько минут')} min={0} max={1440} value={s.letters.minutes} onChange={(minutes) => set({ letters: { ...s.letters, minutes } })} /><span>{tr('мин')}</span></div>, text: <Risk>{tr('Ответ прочитает каждый, у кого есть доступ к этому ящику. Секреты в письме закрыты точками.')}</Risk> }} /></div>
        <Toggle on={s.letters.ask} onChange={(ask) => set({ letters: { ...s.letters, ask } })}>{tr('Писать, когда заявка ждёт ответа клиента')}</Toggle>
      </section>

      <section>
        <h2>{tr('Как выглядит')}</h2>
        <div className="form">
          <label className="input-field"><span>{tr('Название кабинета')}</span><input className="input" maxLength={80} placeholder={tr('Название компании')} value={s.title} onChange={(e) => set({ title: e.target.value })} /></label>
          <label className="input-field"><span>{tr('Приветствие')}</span><textarea className="input" rows={3} maxLength={2000} placeholder={tr('Здесь видны ваши заявки, документы и переписка с нами.')} value={s.hello} onChange={(e) => set({ hello: e.target.value })} /></label>
        </div>
        <p className="hint">{tr('Логотип общий для всей системы.')} <Link href="/settings/general">{tr('Изменить логотип')}</Link></p>
        <p className="hint"><Link href="/settings/look">{tr('Тема и цвет: Оформление')}</Link></p>
      </section>

      <details className="ps-details">
        <summary>{tr('Дополнительно')}</summary>
        <div className="form">
          <Toggle on={s.numbers} onChange={(numbers) => set({ numbers })}>{tr('Показывать номер заявки')}<small>{tr('По номерам клиент может понять, сколько у вас заявок.')}</small></Toggle>
          <Toggle on={s.word} onChange={(word) => set({ word })}>{tr('Отдавать документы и файлом Word')}<small>{tr('Без этого клиент получает только PDF. Документ, у которого есть лишь Word, виден всегда.')}</small></Toggle>
          <div className="input-field"><span>{tr('Сколько дней без посещений клиент остаётся в кабинете')}</span><NumberField label={tr('Сколько дней без посещений клиент остаётся в кабинете')} max={365} value={s.sessionDays} onChange={(sessionDays) => set({ sessionDays })} /></div>
          {s.signup === 'open' && <div className="input-field"><span>{tr('Какой команде отдать нового клиента')}</span><Select label={tr('Какой команде отдать нового клиента')} value={s.signupTeam ?? NONE} options={[{ value: NONE, label: tr('Никакой: его увидит тот, кому открыта вся база') }, ...d.teams.map((x) => ({ value: x.id, label: x.name }))]} onChange={(v) => set({ signupTeam: v === NONE ? null : v })} />{errors.signupTeam && <small className="form-error" role="alert">{errors.signupTeam}</small>}</div>}
          <div className="input-field"><span>{tr('Кто открывает и закрывает клиенту доступ')}</span><Select<StaffMay> label={tr('Кто открывает и закрывает клиенту доступ')} value={s.openBy} options={pickFrom(STAFF_MAY)} onChange={(openBy) => set({ openBy })} /></div>
          <div className="input-field"><span>{tr('Кто может посмотреть кабинет глазами клиента')}</span><Select<StaffMay> label={tr('Кто может посмотреть кабинет глазами клиента')} value={s.lookBy} options={pickFrom(STAFF_MAY)} onChange={(lookBy) => set({ lookBy })} /></div>
          {s.lookBy === 'edit' && <Risk>{tr('Сотрудник увидит заявки, документы и переписку клиента, даже если сами они ему закрыты.')}</Risk>}
          <div className="input-field"><span>{tr('Сколько минут открыт такой просмотр')}</span><NumberField label={tr('Сколько минут открыт просмотр глазами клиента')} min={5} max={480} value={s.lookMinutes} onChange={(lookMinutes) => set({ lookMinutes })} /></div>
        </div>
      </details>
      {open && about(open) && <ProcessDialog key={open} value={added ?? fresh(open)} about={about(open)!} baseId={s.baseId} onClose={() => setOpen(null)} onSave={(p) => { put(p); setOpen(null); }} />}
    </div>
  );
}
