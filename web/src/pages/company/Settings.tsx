// Настройка раздела «Компания»: что видно коллегам, чат всей компании, срок хранения, процесс поручений.
import './company.css';
import { useState } from 'react';
import { CONTACT_MODES, type CompanySettings, type CompanySetup, type ContactMode } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useDirectory } from '../../app/session';
import { ConfirmButton, Loading, NumberField, Picker, Radios, Select, Toggle } from '../../ui/kit';
import { ChoiceGroupList, useChoices } from '../settings/Choices';

function Form({ setup }: { setup: CompanySetup }) {
  const d = useDirectory();
  const [s, setS] = useState<CompanySettings>(setup.settings);
  const change = (p: Partial<CompanySettings>) => setS({ ...s, ...p });
  const modes = (Object.entries(CONTACT_MODES) as [ContactMode, string][]).map(([value, name]) => ({ value, label: tr(name) }));
  const mode = (id: string): ContactMode => s.contacts[id] ?? 'off';
  const save = useSend(() => api.put('/settings/company', { ...s, contacts: Object.fromEntries(setup.fields.map((f) => [f.id, mode(f.id)])) }), { refresh: ['/settings/company', '/company', '/chats'], done: tr('Сохранено') });
  useUnsaved(JSON.stringify(s) !== JSON.stringify(setup.settings));
  const open = useChoices().data?.values.chatsOpen;
  const [was, will] = [setup.settings.keepMonths, s.keepMonths];
  // Короче срок: старые сообщения исчезнут навсегда, поэтому только здесь нужно подтверждение.
  const loses = will !== null && (was === null || will < was) && setup.messages > 0;
  const tasks = d.processes.filter((p) => p.published && !p.isBlock);
  return (
    <div className="stack co-settings">
      <section>
        <h2>{tr('Что коллеги видят друг о друге')}</h2>
        <p className="hint">{tr('Имя, фото, роль, команда, руководитель и отпуск видны всем. Поля ниже берутся из базы «Сотрудники».')}</p>
        {setup.fields.length ? <ul>{setup.fields.map((f) => <li key={f.id}><span>{f.name}</span><Select label={f.name} value={mode(f.id)} options={modes} onChange={(m) => change({ contacts: { ...s.contacts, [f.id]: m } })} /></li>)}</ul> : <p className="hint">{tr('В базе «Сотрудники» нет подходящих полей.')}</p>}
        <Toggle on={s.birthdays} onChange={(birthdays) => change({ birthdays })}>{tr('Показывать дни рождения без года. Каждый может скрыть свой')}</Toggle>
      </section>
      <section>
        <h2>{tr('Чаты')}</h2>
        <Toggle on={s.common} onChange={(common) => change({ common })}>{tr('Общий чат всей компании')}</Toggle>
        <Radios label={tr('Сколько хранить сообщения')} value={s.keepMonths === null ? 'all' : 'some'} onChange={(v) => change({ keepMonths: v === 'all' ? null : (was ?? 12) })}
          options={[{ value: 'all', label: tr('Хранить все сообщения') }, { value: 'some', label: tr('Удалять старые'), hint: tr('Вместе с файлами и без возврата. Срок написан в каждом чате') }]}
          extra={{ some: <label className="row"><span>{tr('Старше, месяцев')}</span><NumberField label={tr('Старше, месяцев')} max={120} value={s.keepMonths ?? 12} onChange={(keepMonths) => change({ keepMonths })} /></label> }} />
        <div className="input-field"><span>{tr('Кнопка «Сделать поручение» у сообщения запускает')}</span><Picker label={tr('Процесс для поручений')} placeholder={tr('Кнопки нет')} value={s.taskProcessId ? [s.taskProcessId] : []} options={tasks.map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => change({ taskProcessId: id ?? null })} /><small className="hint">{tr('Кнопку увидят те, кому разрешено запускать этот процесс')}</small></div>
      </section>
      <p className="hint">{open ? tr('Чаты открыты администратору. Об этом написано в каждом чате.') : tr('Личные сообщения администратор в системе не читает. Об этом написано в каждом личном чате.')}</p>
      {loses ? <ConfirmButton className="btn primary" disabled={save.isPending} title={tr('Удалить сообщения старше {n} {n|месяца|месяцев|месяцев}?', { n: will })} text={tr('Они исчезнут из всех чатов вместе с файлами. Вернуть их будет нельзя.')} confirm={tr('Сохранить и удалить')} onConfirm={() => save.mutate()}>{tr('Сохранить')}</ConfirmButton>
        : <button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button>}
    </div>
  );
}
export function CompanySettingsPage() {
  const { data, error } = useGet<CompanySetup>('/settings/company');
  if (error && !data) return <p className="hint">{error.message}</p>;
  return data ? <><Form key={JSON.stringify(data.settings)} setup={data} /><div className="settings-parts co-rules"><ChoiceGroupList group="talk" title={tr('Правила общения')} /></div></> : <Loading />;
}
