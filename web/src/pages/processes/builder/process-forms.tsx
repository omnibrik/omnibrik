// Настройки старта и всего процесса.
import { Copy, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from 'wouter';
import type { AccessRow, StartLink } from '@crm/shared/builder';
import { everything } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Start } from '@crm/shared/process';
import { api, refresh, useGet, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Chips, ConfirmButton, Dialog, Field, Icon, IconButton, IconPicker, Picker, Radios, Select, TextField } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { MailStartForm } from '../../settings/mail/StepForm';
import { GuideForm } from '../../talk/GuideForm';
import { ClientStart, useClientBase } from '../../talk/MessageForm';
import { AccessDialog } from '../Access';
import { useStore } from '../store';
import { useCtx } from './context';
import { useTeamOptions } from './fields';
import { FormBuilder } from './FormBuilder';
import { HookForm } from './hook/HookForm';
import { withoutLost } from './hook/model';
import { DateStartForm, ScheduleForm } from './start-forms';
import { TemplateField } from './values';

export const copyText = async (text: string, done = tr('Ссылка скопирована')) => {
  try {
    await navigator.clipboard.writeText(text);
    say(done);
  } catch {
    say(tr('Не получилось скопировать. Выделите адрес и скопируйте вручную'));
  }
};

function LinkBox({ kind }: { kind: 'link' | 'webhook' }) {
  const item = useStore((s) => s.item)!;
  const url = `/processes/${item.id}/link`;
  // Адрес зависит от вида запуска, поэтому сначала черновик должен сохраниться.
  const saved = useStore((s) => s.stored?.def.start.kind === kind);
  const link = useGet<{ link: StartLink | null }>(saved ? url : null);
  const issue = useSend(() => api.post<{ link: StartLink }>(url), { refresh: [url], done: tr('Новая ссылка готова') });
  const value = link.data?.link;
  return (
    <div className="link-box">
      {value ? (
        <>
          <div className="row">
            <input className="input" readOnly aria-label={tr('Адрес')} value={value.url} onFocus={(e) => e.target.select()} />
            <IconButton label={tr('Скопировать')} side="left" onClick={() => void copyText(value.url)}><Copy size={15} /></IconButton>
          </div>
          <ConfirmButton className="link" title={tr('Заменить ссылку новой?')} text={tr('Старая перестанет работать сразу, даже если её уже кому-то отправили.')} confirm={tr('Заменить')} onConfirm={() => issue.mutate()}>
            <RefreshCw size={13} /> {tr('Заменить новой')}
          </ConfirmButton>
        </>
      ) : (
        <button type="button" className="btn small" disabled={!saved || issue.isPending} onClick={() => issue.mutate()}>{tr('Создать ссылку')}</button>
      )}
      {item.published === null && <p className="hint">{kind === 'webhook' ? tr('Пробное сообщение адрес примет уже сейчас. Заявки начнутся после публикации процесса.') : tr('Заработает после публикации процесса')}</p>}
    </div>
  );
}

export function StartForm() {
  const d = useDirectory();
  const { ctx } = useCtx();
  const { patchDef } = useStore.getState();
  const [access, setAccess] = useState(false);
  const clients = useClientBase();
  const item = useStore((s) => s.item)!;
  const { start, form, title } = ctx.def;
  const set = (next: Start, key?: string) => patchDef({ start: next }, key);
  const base = start.kind === 'row' ? d.base(start.baseId) : undefined;
  const fresh = (kind: Start['kind']): Start => {
    switch (kind) {
      case 'row': return { kind, baseId: null, on: 'create', filter: everything };
      case 'date': return { kind, baseId: null, field: '', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', filter: everything };
      case 'schedule': return { kind, every: 'month', day: 1, time: '10:00' };
      case 'client': return { kind, channels: [], words: [], on: 'first', baseId: clients };
      case 'mail': return { kind, mailboxId: null, filter: everything, on: 'any', robots: false, baseId: clients };
      default: return { kind };
    }
  };
  const who = <button type="button" className="link" onClick={() => setAccess(true)}>{tr('Кто может запускать')}</button>;
  /** Процесс, который начинается со строки, можно запустить и кнопкой в её карточке. */
  const byHand = <p className="hint">{tr('Запустить можно и вручную: кнопкой в карточке строки или сразу для выбранных строк.')} {who}</p>;
  return (
    <>
      <Field q={tr('Когда запускать процесс?')}>
        <Radios label={tr('Запуск')} value={start.kind}
          options={[
            { value: 'button', label: tr('По кнопке'), hint: tr('Сотрудник запускает сам') },
            { value: 'row', label: tr('Когда меняется база'), hint: tr('Появилась или изменилась строка') },
            { value: 'date', label: tr('По дате в строке'), hint: tr('За 3 дня до окончания договора, в день рождения, через неделю после покупки') },
            { value: 'schedule', label: tr('По расписанию'), hint: tr('Каждые несколько минут, часов, по дням недели или раз в месяц') },
            { value: 'client', label: tr('Клиент написал'), hint: tr('Пришло сообщение из почты, мессенджера или другого канала') },
            { value: 'mail', label: tr('Пришло письмо'), hint: tr('В нужный ящик, с условием по теме, тексту или отправителю') },
            { value: 'link', label: tr('По ссылке'), hint: tr('Любой человек открывает форму без входа в CRM') },
            { value: 'webhook', label: tr('Из другого сервиса'), hint: tr('Сервис присылает данные на адрес процесса') },
          ]}
          onChange={(kind) => set(fresh(kind))}
          extra={{
            button: who,
            row: start.kind === 'row' && (
              <>
                <Select label={tr('База')} placeholder={tr('Выберите базу')} value={start.baseId} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={(baseId) => baseId !== start.baseId && set({ ...start, baseId, filter: everything })} />
                <Select label={tr('Событие')} value={start.on} options={[{ value: 'create', label: tr('Появилась новая строка') }, { value: 'change', label: tr('Строка изменилась') }]} onChange={(on) => set({ ...start, on })} />
                {base && <FilterEditor filter={start.filter} fields={base.fields} empty={start.on === 'create' ? tr('Запускается для каждой новой строки') : tr('Добавьте условие: заявка начнётся, когда оно станет верным')} onChange={(filter) => set({ ...start, filter }, 'filter')} />}
                {base && byHand}
              </>
            ),
            date: start.kind === 'date' && <><DateStartForm start={start} onChange={set} />{start.field && byHand}</>,
            schedule: start.kind === 'schedule' && <ScheduleForm start={start} onChange={set} />,
            client: start.kind === 'client' && <ClientStart start={start} onChange={set} />,
            mail: start.kind === 'mail' && <MailStartForm start={start} onChange={set} />,
            link: start.kind === 'link' && <LinkBox kind="link" />,
            webhook: start.kind === 'webhook' && (
              <>
                <LinkBox kind="webhook" />
                <HookForm start={start} form={form} onChange={patchDef} />
              </>
            ),
          }} />
      </Field>
      {start.kind !== 'schedule' && (
        <Field q={start.kind === 'webhook' ? tr('Какие данные придут?') : tr('Что заполнить при запуске?')} hint={start.kind === 'row' || start.kind === 'date' ? tr('Значения строки доступны и так. Поля нужны, если заявку запускают вручную или из другого процесса') : start.kind === 'client' || start.kind === 'mail' ? tr('Поля заполняет сотрудник, когда сам создаёт заявку из переписки. Если заявку начал клиент, они останутся пустыми') : undefined}>
          <FormBuilder form={form} who={start.kind === 'webhook' ? null : 'start'} outside={start.kind === 'link'} onChange={(next, key) => patchDef(start.kind === 'webhook' ? { form: next, start: withoutLost(start, next) } : { form: next }, key)} />
        </Field>
      )}
      <Field q={tr('Как называть заявки?')} hint={tr('По названию заявку находят в списках и задачах')}>
        <TemplateField label={tr('Название заявки')} rows={1} placeholder={tr('Например, Платёж: {За что платим}')} value={title} onChange={(v) => patchDef({ title: v }, 'title')} />
      </Field>
      <AccessDialog object="process" id={item.id} name={item.name} open={access} onOpenChange={setAccess} />
    </>
  );
}

function AccessSummary({ id }: { id: string }) {
  const d = useDirectory();
  const rows = useGet<AccessRow[]>(`/processes/${id}/access`).data ?? [];
  const who = (test: (g: AccessRow['inherited']) => boolean) => rows.filter((r) => !r.admin && test(r.own ?? r.inherited)).map((r) => d.role(r.roleId)?.name).join(', ') || tr('только администратор');
  return (
    <dl className="summary">
      <dt>{tr('Запускают')}</dt><dd>{who((g) => g.start)}</dd>
      <dt>{tr('Следят')}</dt><dd>{who((g) => g.watch !== 'none')}</dd>
      <dt>{tr('Меняют')}</dt><dd>{who((g) => g.edit)}</dd>
    </dl>
  );
}

export function ProcessForm() {
  const d = useDirectory();
  const teams = useTeamOptions();
  const [, go] = useLocation();
  const item = useStore((s) => s.item)!;
  const doc = useStore((s) => s.doc)!;
  const { patch, patchDef } = useStore.getState();
  const [access, setAccess] = useState(false);
  const [icons, setIcons] = useState(false);
  const archive = useSend(async () => {
    await useStore.getState().flush();
    await api.post(`/processes/${item.id}/archive`);
  }, { refresh: ['/processes', '/directory'], onDone: () => { go('/processes'); say(tr('«{name}» в архиве', { name: item.name }), () => void api.post(`/processes/${item.id}/restore`).then(() => refresh('/processes', '/directory'), (e: Error) => say(e.message))); } });
  const some = doc.def.teams;
  const owners = doc.ownerIds ?? (item.authorId ? [item.authorId] : []);
  return (
    <>
      <Field q={tr('О чём этот процесс?')}>
        <TextField long label={tr('Описание')} placeholder={tr('Коротко, чтобы поняли коллеги')} value={doc.about} onChange={(about) => patch({ about }, 'about')} />
      </Field>
      <Field q={tr('Вид и значок')}>
        <div className="row">
          <button type="button" className="icon-pick" aria-label={tr('Выбрать значок')} onClick={() => setIcons(true)}><Icon name={doc.icon} /></button>
          <Select label={tr('Вид процесса')} value={doc.kindId} options={d.kinds.map((k) => ({ value: k.id, label: k.name, color: k.color }))} onChange={(kindId) => patch({ kindId })} />
        </div>
        <Dialog open={icons} onOpenChange={setIcons} title={tr('Значок процесса')}>
          <IconPicker value={doc.icon} onChange={(icon) => { patch({ icon }); setIcons(false); }} />
        </Dialog>
      </Field>
      <Field q={tr('Кто отвечает за процесс?')} hint={tr('Видит все его заявки и получает предупреждения о сбоях. Менять процесс это не разрешает')}>
        <Picker multiple label={tr('Ответственные')} placeholder={tr('Выберите сотрудников')} value={owners} options={d.users.filter((u) => u.active || owners.includes(u.id)).map((u) => ({ value: u.id, label: u.name, hint: u.active ? d.team(u.teamId)?.name : tr('не работает') }))}
          onChange={(ids) => patch({ ownerIds: ids.length ? ids : null })} />
      </Field>
      <Field q={tr('Какие команды по нему работают?')}>
        <Radios label={tr('Команды')} value={some ? 'some' : 'all'} options={[{ value: 'all', label: tr('Все команды') }, { value: 'some', label: tr('Только выбранные') }]} onChange={(v) => patchDef({ teams: v === 'all' ? null : [] })}
          extra={{ some: some && <Chips options={teams} value={some} onChange={(next) => patchDef({ teams: next })} /> }} />
      </Field>
      <Field q={tr('Кому он доступен?')}>
        <AccessSummary id={item.id} />
        <button type="button" className="btn small fit" onClick={() => setAccess(true)}>{tr('Настроить доступ')}</button>
        <AccessDialog object="process" id={item.id} name={doc.name} open={access} onOpenChange={setAccess} />
      </Field>
      <GuideForm guide={doc.def.guide} stepId="" onChange={(guide, key) => patchDef({ guide }, key)} />
      <Field q={tr('Больше не нужен?')} hint={item.usedBy.length ? tr('Его запускают процессы: {list}. После архива они остановятся на этом шаге', { list: item.usedBy.join(', ') }) : tr('Начатые заявки дойдут до конца, новые начать будет нельзя')}>
        {item.usedBy.length ? (
          <ConfirmButton className="btn small fit" title={tr('Убрать в архив?')} text={tr('Процессы {list} запускают его как шаг и начнут останавливаться с ошибкой.', { list: item.usedBy.join(', ') })} confirm={tr('Убрать в архив')} onConfirm={() => archive.mutate()}>{tr('Убрать в архив')}</ConfirmButton>
        ) : (
          <button type="button" className="btn small fit" disabled={archive.isPending} onClick={() => archive.mutate()}>{tr('Убрать в архив')}</button>
        )}
      </Field>
    </>
  );
}
