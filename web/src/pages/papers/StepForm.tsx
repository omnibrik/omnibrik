// Конструктор процессов: шаг «Создать документ».
import { Link } from 'wouter';
import { kindOf } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PaperItem } from '@crm/shared/papers';
import type { PaperStep } from '@crm/shared/process';
import { startBaseId } from '@crm/shared/tree';
import { useGet } from '../../app/api';
import { useCan } from '../../app/session';
import { Field, Picker, Radios, Select, TextField, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { useCtx } from '../processes/builder/context';
import { DueRow } from '../processes/builder/fields';
import { RefField } from '../processes/builder/values';
import { newBranch, newField } from '../processes/model/edit';
import { useStore } from '../processes/store';

const FORMATS = { pdf: 'PDF', word: 'Word' };

export function PaperForm({ step }: { step: PaperStep }) {
  const { ctx, usable } = useCtx();
  const patch = useStore((s) => s.patchStep);
  const patchField = useStore((s) => s.patchField);
  const processId = useStore((s) => s.item?.id);
  const builds = useCan('processes');
  const { data } = useGet<PaperItem[]>('/papers');
  const set = (p: Partial<PaperStep>, key?: string) => patch(step.id, p, key);
  const start = startBaseId(ctx.def);
  const links = usable.filter((v) => kindOf(v.field) === 'link' && v.field.linkBaseId);
  const fits = (p: PaperItem) => (p.def.source.kind === 'process' ? p.def.source.processId === processId : p.def.source.baseId === start || links.some((v) => v.field.linkBaseId === (p.def.source.kind === 'base' ? p.def.source.baseId : null)));
  const about = (p: PaperItem) => (p.def.source.kind === 'process' ? tr('О заявке этого процесса') : tr('О строке базы «{name}»', { name: ctx.d.base(p.def.source.baseId)?.name ?? '…' }));
  const paper = data?.find((p) => p.id === step.paperId);
  const base = paper?.def.source.kind === 'base' ? paper.def.source.baseId : null;
  const files = (ctx.d.base(base)?.fields ?? []).filter((f) => f.type === 'file');
  const rows = [...(base && base === start ? [{ value: '-', label: tr('О строке, с которой началась заявка') }] : []), ...links.filter((v) => v.field.linkBaseId === base).map((v) => ({ value: v.ref, label: tr('О строке из «{name}»', { name: v.field.name }) }))];
  const pick = (id: string) => {
    const p = data?.find((x) => x.id === id);
    if (!p || id === step.paperId) return;
    const from = p.def.source.kind === 'base' ? p.def.source.baseId : null;
    const { formats } = p.def;
    set({ paperId: id, rowField: null, row: !from || from === start ? null : (links.find((v) => v.field.linkBaseId === from)?.ref ?? null), format: formats.includes('pdf') ? 'pdf' : 'word' });
  };
  const ask = (on: boolean) => {
    if (on) return set({ consent: { to: null, due: { n: 7, unit: 'day' } }, branches: [newBranch(tr('Согласен'), null), newBranch(tr('Не согласился'), null)] });
    const lost = step.branches?.some((b) => b.steps.length);
    set({ consent: null, branches: undefined });
    if (lost) say(tr('Ветки удалены вместе с шагами'), () => useStore.getState().undo());
  };
  const list = data?.filter((p) => fits(p) || p.id === step.paperId) ?? [];
  const { consent } = step;
  const to = consent?.to && 'ref' in consent.to ? consent.to.ref : null;
  return (
    <>
      <Field q={tr('Какой документ создать?')} hint={data && !list.length ? tr('Подходящих шаблонов пока нет. Нужен шаблон о заявке этого процесса или о строке базы, с которой он работает') : undefined}>
        {(list.length > 0 || step.paperId) && (
          <Picker required label={tr('Шаблон документа')} placeholder={step.paperId && data ? tr('Шаблон удалён или в архиве') : tr('Выберите шаблон')} value={paper ? [paper.id] : []} options={list.map((p) => ({ value: p.id, label: p.name, hint: about(p) }))} onChange={([id]) => id && pick(id)} />
        )}
        {builds && <Link href={paper ? `/papers/${paper.id}` : `/papers/new?process=${processId}`} className="link">{paper ? tr('Открыть шаблон') : tr('Создать шаблон')}</Link>}
      </Field>
      {paper && base && (
        <Field q={tr('О какой строке документ?')}>
          {rows.length ? <Select label={tr('О какой строке документ')} placeholder={tr('Выберите строку')} value={step.row ?? (base === start ? '-' : null)} options={rows} onChange={(v) => set({ row: v === '-' ? null : v })} />
            : <p className="hint">{tr('В заявке нет строки этой базы. Добавьте в форму поле «Связь с базой» или начните процесс со строки')}</p>}
        </Field>
      )}
      {paper && (
        <Field q={tr('Какой файл нужен?')}>
          <Select label={tr('Вид файла')} value={step.format} placeholder={tr('Шаблон такой файл не даёт')} options={[...paper.def.formats.map((f) => ({ value: f as PaperStep['format'], label: FORMATS[f] })), ...(paper.def.formats.length > 1 ? [{ value: 'both' as const, label: tr('PDF и Word') }] : [])]} onChange={(format) => set({ format })} />
        </Field>
      )}
      <Field q={tr('Куда положить файл?')} hint={tr('В списке документов заявки он будет в любом случае')}>
        <Toggle on={!!step.field} onChange={(on) => set({ field: on ? { ...newField('file'), name: tr('Документ') } : null })}>{tr('В поле заявки')}</Toggle>
        {step.field && <TextField label={tr('Название поля')} placeholder={tr('Название поля')} value={step.field.name} onChange={(name) => patchField(step.field!.id, { name }, 'name')} />}
        {files.length > 0 && <Select label={tr('Поле строки')} value={step.rowField ?? '-'} options={[{ value: '-', label: tr('В строку базы не класть') }, ...files.map((f) => ({ value: f.id, label: tr('В поле строки «{name}»', { name: f.name }) }))]} onChange={(v) => set({ rowField: v === '-' ? null : v })} />}
      </Field>
      <Field q={tr('Если заявка вернётся на этот шаг?')}>
        <Radios label={tr('Если заявка вернётся на этот шаг')} value={step.renew ? 'new' : 'same'} onChange={(v) => set({ renew: v === 'new' || undefined })}
          options={[{ value: 'same', label: tr('Новая версия того же документа'), hint: tr('Номер прежний, старый файл остаётся в списке') }, { value: 'new', label: tr('Другой документ'), hint: tr('Со своим номером') }]} />
      </Field>
      <Field q={tr('Нужно ли согласие клиента?')} hint={consent ? tr('Клиент открывает PDF по личной ссылке, вводит код и отвечает. Это простое подтверждение, а не усиленная электронная подпись') : undefined}>
        <Toggle on={!!consent} onChange={ask}>{tr('Попросить клиента согласиться и ждать ответа')}</Toggle>
        {consent && (
          <Radios label={tr('Куда прислать ссылку и код')} value={consent.to ? 'field' : 'chat'} onChange={(v) => set({ consent: { ...consent, to: v === 'chat' ? null : { ref: '' } } })}
            options={[{ value: 'chat', label: tr('В чат, где клиент писал последним') }, { value: 'field', label: tr('На почту или телефон из заявки'), hint: tr('По SMS приходит только код, ссылку отправит сотрудник') }]}
            extra={{ field: <RefField label={tr('Почта или телефон')} placeholder={tr('Выберите поле')} types={['email', 'phone', 'text']} value={to || null} onChange={(ref) => set({ consent: { ...consent, to: { ref } } })} /> }} />
        )}
        {consent && <div className="input-field"><span>{tr('Сколько ждать ответа')}</span><DueRow due={consent.due ?? { n: 14, unit: 'day' }} onChange={(due, key) => set({ consent: { ...consent, due } }, key)} /></div>}
      </Field>
    </>
  );
}
