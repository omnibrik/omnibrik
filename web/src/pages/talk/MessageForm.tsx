// Конструктор: шаг «Сообщение клиенту» и старт «Клиент написал».
import { Plus } from 'lucide-react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { fillText, textRefs, type MessageStep, type Start } from '@crm/shared/process';
import type { InboxSettings, ReadyTemplate } from '@crm/shared/talk';
import { useGet } from '../../app/api';
import { useCan, useDirectory } from '../../app/session';
import { Field, Radios, Segmented, Select, TextField, Toggle } from '../../ui/kit';
import { useCtx } from '../processes/builder/context';
import { DueRow, FailField } from '../processes/builder/fields';
import { RevealField } from '../processes/builder/RevealField';
import { RefField, RefTags, TemplateField, ValueMenu } from '../processes/builder/values';
import { newField } from '../processes/model/edit';
import { useStore } from '../processes/store';
import { useChannels } from './channels';
import { ChannelChips, Words } from './Settings';
import { templateHint, TemplateLook } from './TemplateForm';

/** База клиентов из настроек «Входящих». */
export const useClientBase = (): string | null => useGet<InboxSettings>('/inbox/settings').data?.baseId ?? null;

/** Канал с окном ответа примет первое и позднее сообщение только одобренным шаблоном: его выбирают заранее. */
function TemplateReserve({ step, set }: { step: MessageStep; set: (p: Partial<MessageStep>, key?: string) => void }) {
  const { data } = useGet<ReadyTemplate[]>('/inbox/templates/ready');
  const { ctx } = useCtx();
  const own = step.template;
  if (!own && !data?.length) return null;
  const key = (x: { channel: string; id: string }) => `${x.channel} ${x.id}`;
  const t = data?.find((x) => own && key(x) === key(own));
  const pick = (x: ReadyTemplate) => set({ template: { channel: x.channel, id: x.id, values: x.fields.map(() => '') } });
  return (
    <Field q={tr('Если обычный текст не примут?')} hint={tr('Когда клиент ещё не писал или молчит дольше суток, WhatsApp принимает только одобренный шаблон')}>
      <Toggle on={!!own} onChange={(on) => (on && data?.length ? pick(data[0]) : set({ template: undefined }))}>{tr('Отправить одобренный шаблон')}</Toggle>
      {own && data && (
        <>
          <Select label={tr('Шаблон')} value={t ? key(t) : null} placeholder={tr('Шаблона больше нет, выберите другой')} options={data.map((x) => ({ value: key(x), label: `${x.channelName}: ${x.name}, ${x.lang}`, hint: templateHint(x) }))} onChange={(v) => { const x = data.find((y) => key(y) === v); if (x) pick(x); }} />
          {t?.fields.map((name, i) => <div key={`${t.id}:${i}`} className="input-field"><span>{name}</span><TemplateField label={name} rows={1} value={own.values[i] ?? ''} onChange={(v) => set({ template: { ...own, values: t.fields.map((_, n) => (n === i ? v : (own.values[n] ?? ''))) } }, `template:${i}`)} /></div>)}
          {t && <TemplateLook t={t} values={own.values.map((v) => fillText(v, (ref) => `{${ctx.field(ref)?.name ?? ref}}`))} />}
          <p className="hint">{tr('Файлы вместе с шаблоном не уходят, а скрытые значения остаются точками.')}</p>
        </>
      )}
    </Field>
  );
}

export function MessageForm({ step }: { step: MessageStep }) {
  const patch = useStore((s) => s.patchStep);
  const set = (p: Partial<MessageStep>, key?: string) => patch(step.id, p, key);
  return (
    <>
      <Field q={tr('Кому?')}>
        <Radios label={tr('Кому')} value={typeof step.to === 'string' ? 'field' : 'own'}
          options={[
            { value: 'own', label: tr('Клиенту этой заявки'), hint: tr('Тому, кто написал сам, или тому, чья строка начала заявку') },
            { value: 'field', label: tr('Клиенту из поля'), hint: tr('Например, заявку начала сделка, а написать нужно клиенту, который в ней выбран') },
          ]}
          onChange={(v) => (v === 'field') !== (typeof step.to === 'string') && set({ to: v === 'field' ? '' : undefined })}
          extra={{
            field: (
              <>
                <RefField label={tr('В каком поле выбран клиент')} placeholder={tr('Выберите поле «Связь с базой»')} types={['link']} value={step.to || null} onChange={(to) => set({ to })} />
                <p className="hint">{tr('Адрес возьмётся из телефона или почты этой строки. Если выбрано несколько строк, сообщение получит первая')}</p>
              </>
            ),
          }} />
      </Field>
      <Field q={tr('Что написать клиенту?')} hint={tr('Сообщение уйдёт туда, откуда клиент писал последним')}>
        <TemplateField label={tr('Текст сообщения')} rows={3} placeholder={tr('Например, ваш заказ собран')} value={step.text} onChange={(text) => set({ text }, 'text')} />
        <RefTags value={step.files} onChange={(files) => set({ files })} />
        <ValueMenu types={['file']} onPick={(v) => !step.files.includes(v.ref) && set({ files: [...step.files, v.ref] })}>
          <button type="button" className="add"><Plus size={15} /> {tr('Приложить файл из заявки')}</button>
        </ValueMenu>
      </Field>
      <TemplateReserve step={step} set={set} />
      <RevealField q={tr('Отправить клиенту целиком')} value={step.reveal ?? []} only={textRefs(step.text)} onChange={(reveal) => set({ reveal })}
        hint={tr('Без отметки клиент получит точки вместо значения. Выдача один раз отметится в истории заявки, а в переписке значение останется скрытым')} />
      <Field q={tr('Ждать ответа?')}>
        <Toggle on={step.wait} onChange={(wait) => set({ wait, reply: wait ? (step.reply ?? newField('text', tr('Ответ клиента'))) : step.reply })}>{tr('Не идти дальше, пока клиент не ответит')}</Toggle>
        {step.wait && step.reply && (
          <>
            <div className="input-field"><span>{tr('В какое поле записать ответ')}</span><TextField label={tr('Название поля')} value={step.reply.name} onChange={(name) => set({ reply: { ...step.reply!, name } }, 'reply')} /></div>
            <Segmented label={tr('Какой ответ нужен')} value={step.reply.type === 'file' ? 'file' : 'text'} options={[{ value: 'text', label: tr('Текст') }, { value: 'file', label: tr('Файл') }]} onChange={(type) => set({ reply: { ...step.reply!, type } })} />
            <Select label={tr('Сколько ждать')} value={step.due ? 'due' : 'any'} options={[{ value: 'any', label: tr('Ждать сколько потребуется') }, { value: 'due', label: tr('Ждать ограниченное время') }]} onChange={(v) => set({ due: v === 'due' ? { n: 1, unit: 'day' } : null })} />
            {step.due && (
              <>
                <DueRow due={step.due} onChange={(due, key) => set({ due }, key)} />
                <p className="hint">{tr('Если клиент не ответит, заявка пойдёт дальше. Ответил он или нет, можно проверить в шаге «Условие».')}</p>
              </>
            )}
          </>
        )}
      </Field>
      <FailField step={step} />
    </>
  );
}

type ClientStartDef = Extract<Start, { kind: 'client' }>;
export function ClientStart({ start, onChange }: { start: ClientStartDef; onChange: (start: ClientStartDef, key?: string) => void }) {
  const d = useDirectory();
  const channels = useChannels();
  const settings = useCan('settings');
  const base = useClientBase();
  /** Ещё ни один не подключён. Список не загрузился: говорить об этом рано. */
  const none = channels.list.length > 0 && !channels.list.some((c) => c.sends && !c.off);
  return (
    <>
      <Radios label={tr('На какое сообщение')} value={start.on} onChange={(on) => onChange({ ...start, on })}
        options={[{ value: 'first', label: tr('Начало переписки'), hint: tr('Клиент написал впервые или после закрытия диалога') }, { value: 'any', label: tr('Любое сообщение'), hint: tr('Пока у клиента нет открытой заявки этого процесса') }]} />
      <div className="input-field">
        <span>{tr('Откуда пишет. Не выбрано: отовсюду')}</span>
        <ChannelChips label={tr('Откуда пишет')} sends value={start.channels} onChange={(v) => onChange({ ...start, channels: v })} />
        {none && !start.channels.length && <p className="hint">{tr('Каналы ещё не подключены: заявки начнутся, когда появится первый.')}</p>}
      </div>
      <div className="input-field"><span>{tr('Слова в сообщении. Пусто: любые')}</span><Words label={tr('Слова в сообщении')} value={start.words} onChange={(words) => onChange({ ...start, words }, 'words')} /></div>
      {base ? start.baseId !== base && <button type="button" className="link" onClick={() => onChange({ ...start, baseId: base })}>{tr('Подключить базу «{name}», чтобы брать данные клиента', { name: d.base(base)?.name ?? '…' })}</button>
        : <p className="hint">{tr('База клиентов не выбрана, поэтому данные клиента в процессе недоступны.')} {settings && <Link href="/inbox/settings">{tr('Выбрать')}</Link>}</p>}
    </>
  );
}
