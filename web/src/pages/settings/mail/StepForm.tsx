// Конструктор: шаг «Отправить письмо» и старт «Пришло письмо».
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { MAIL_VALUES, marksToHtml, type MailSender } from '@crm/shared/mail';
import { textRefs, type MailStart, type MailStep } from '@crm/shared/process';
import { loopOf } from '@crm/shared/tree';
import { useGet } from '../../../app/api';
import { useCan, useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Field, Radios, Select, Toggle } from '../../../ui/kit';
import { useCtx } from '../../processes/builder/context';
import { FailField } from '../../processes/builder/fields';
import { RevealField } from '../../processes/builder/RevealField';
import { OperandField, RefTags, TemplateField, ValueMenu } from '../../processes/builder/values';
import { toNames } from '../../processes/model/tokens';
import { useStore } from '../../processes/store';
import { useClientBase } from '../../talk/MessageForm';
import './mail.css';

function BoxField({ value, any, reads, onChange }: { value: string | null; any: string; reads?: boolean; onChange: (id: string | null) => void }) {
  const { data } = useGet<MailSender[]>('/mail/senders');
  const settings = useCan('settings');
  const list = (data ?? []).filter((b) => !reads || b.reads);
  // Ящик выбрал другой человек, а этому он не открыт: выбор остаётся, но назвать его нельзя.
  const hidden = value && data && !list.some((b) => b.id === value);
  if (data && !list.length && !hidden) return <p className="hint">{reads ? tr('Ни один ящик пока не принимает письма.') : tr('Почта ещё не подключена.')} {settings ? <Link href="/settings/mail">{tr('Подключить ящик')}</Link> : tr('Это делает администратор.')}</p>;
  return <Select label={tr('Почтовый ящик')} value={value ?? '-'} options={[{ value: '-', label: any }, ...list.map((b) => ({ value: b.id, label: `${b.name}: ${b.address}` })), ...(hidden ? [{ value, label: tr('Ящик, который вам не открыт') }] : [])]} onChange={(v) => onChange(v === '-' ? null : v)} />;
}

export function MailForm({ step }: { step: MailStep }) {
  const { ctx } = useCtx();
  const patch = useStore((s) => s.patchStep);
  const [look, setLook] = useState(false);
  const set = (p: Partial<MailStep>, key?: string) => patch(step.id, p, key);
  const inLoop = !!loopOf(ctx.def.steps, step.id);
  const bulk = inLoop || !!step.bulk;
  const html = useMemo(() => (look ? marksToHtml(toNames(step.text, ctx.values, 'text')) : ''), [look, step.text, ctx]);
  return (
    <>
      <Field q={tr('Кому?')} hint={tr('Один адрес. Ответ на письмо вернётся в эту же заявку')}>
        <OperandField field={{ id: 'to', name: tr('Адрес получателя'), type: 'email' }} value={step.to} formula={false} onChange={(to) => set({ to }, 'to')} />
      </Field>
      <Field q={tr('Тема⟨письма⟩')}><TemplateField label={tr('Тема письма')} rows={1} placeholder={tr('Например, ваш заказ собран')} value={step.subject} onChange={(subject) => set({ subject }, 'subject')} /></Field>
      <Field q={tr('Что написать?')} hint={tr('**жирный**, _курсив_, # заголовок, «- » в начале строки: список, [слова](https://адрес): ссылка')}>
        <TemplateField label={tr('Текст письма')} rows={7} placeholder={tr('Здравствуйте!')} value={step.text} onChange={(text) => set({ text }, 'text')} />
        <button type="button" className="link" aria-expanded={look} onClick={() => setLook(!look)}>{look ? tr('Скрыть образец') : tr('Как это будет выглядеть')}</button>
        {look && <iframe className="mail-preview" sandbox="" title={tr('Образец письма')} srcDoc={`<!doctype html><meta charset="utf-8"><body style="margin:0;padding:14px;font:15px/1.5 system-ui,sans-serif;color:#1d1d1f;background:#fff">${html}</body>`} />}
        <RefTags value={step.files} onChange={(files) => set({ files })} />
        <ValueMenu types={['file']} onPick={(v) => !step.files.includes(v.ref) && set({ files: [...step.files, v.ref] })}>
          <button type="button" className="add"><Plus size={15} /> {tr('Приложить файл из заявки')}</button>
        </ValueMenu>
      </Field>
      <RevealField q={tr('Отправить целиком')} value={step.reveal ?? []} only={textRefs(step.text)} onChange={(reveal) => set({ reveal })}
        hint={tr('Без отметки получатель увидит точки вместо значения. Письмо останется в чужой почте, забрать его назад нельзя')} />
      <Field q={tr('С какого ящика?')}><BoxField value={step.mailboxId} any={tr('Подобрать: куда писал клиент или ящик команды')} onChange={(mailboxId) => set({ mailboxId })} /></Field>
      <Field q={tr('Это рассылка?')}>
        {inLoop ? <p>{tr('Да: шаг стоит внутри «Для каждой строки», и письмо получат многие.')}</p> : <Toggle on={!!step.bulk} onChange={(on) => set({ bulk: on || undefined })}>{tr('Новости, акции и другие письма не по делу получателя')}</Toggle>}
        {bulk && <p className="mail-note">{tr('Рассылать можно только тем, кто на это согласился. Отметьте согласие отдельным полем и отбирайте по нему. В письме будет ссылка «Отписаться», отписавшиеся его не получат, а сверх предела ящика письма уйдут в следующие часы.')}</p>}
      </Field>
      <FailField step={step} />
    </>
  );
}

export function MailStartForm({ start, onChange }: { start: MailStart; onChange: (start: MailStart, key?: string) => void }) {
  const d = useDirectory();
  const base = useClientBase();
  return (
    <>
      <div className="input-field"><span>{tr('В какой ящик')}</span><BoxField reads value={start.mailboxId} any={tr('В любой')} onChange={(mailboxId) => onChange({ ...start, mailboxId })} /></div>
      <Radios label={tr('На какое письмо')} value={start.on} onChange={(on) => onChange({ ...start, on })}
        options={[{ value: 'first', label: tr('Начало переписки'), hint: tr('Человек написал впервые или после закрытия диалога') }, { value: 'any', label: tr('Любое письмо'), hint: tr('Пока у отправителя нет открытой заявки этого процесса') }, { value: 'each', label: tr('Каждое письмо отдельно'), hint: tr('Например, каждое письмо это новый заказ') }]} />
      <FilterEditor filter={start.filter} fields={MAIL_VALUES.map((f) => ({ ...f, name: tr(f.name) }))} empty={tr('Подходит любое письмо. Добавьте условие, например по теме')} onChange={(filter) => onChange({ ...start, filter }, 'filter')} />
      <Toggle on={start.robots} onChange={(robots) => onChange({ ...start, robots })}>{tr('Брать и письма программ')}</Toggle>
      <p className="hint">{tr('Уведомления магазинов и банков, рассылки. Автоответы об отпуске и ответы на письма других заявок процесс не запускают никогда.')}</p>
      {base && start.baseId !== base && <button type="button" className="link" onClick={() => onChange({ ...start, baseId: base })}>{tr('Подключить базу «{name}», чтобы брать данные клиента', { name: d.base(base)?.name ?? '…' })}</button>}
    </>
  );
}
