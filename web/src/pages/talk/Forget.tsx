// «Личное»: чат уходит из CRM, и новые сообщения из него больше не берутся. Открывается из диалога и из списка «Личное» у подключения.
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { Dialog, Radios } from '../../ui/kit';

type Past = 'wipe' | 'keep';
/** Что делать с прошлой перепиской, решает человек: стёртое не вернуть, а оставленное увидят коллеги. Поэтому ответа по умолчанию нет. */
export function Forget({ name, busy, error, onYes, onClose }: { name: string; busy: boolean; error?: string; onYes: (wipe: boolean) => void; onClose: () => void }) {
  const [past, setPast] = useState<Past | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Убрать из CRM и больше не брать?')} about={tr('{name}: новые сообщения останутся только в телефоне. Вернуть этот чат можно в «Настройках», «Каналы», кнопкой «Личное» на карточке этого подключения.', { name })}>
      <form data-kept onSubmit={(e: FormEvent) => { e.preventDefault(); if (past && !busy) onYes(past === 'wipe'); }}>
        <b>{tr('Что сделать с перепиской, которая уже здесь?')}</b>
        <Radios<Past | ''> label={tr('Что сделать с перепиской, которая уже здесь?')} value={past ?? ''} onChange={(v) => v && setPast(v)} options={[
          { value: 'wipe', label: tr('Стереть'), hint: tr('Сообщения и файлы исчезнут у всех сотрудников. Вернуть их нельзя') },
          { value: 'keep', label: tr('Оставить'), hint: tr('Её по-прежнему увидят все, кому открыто это подключение') },
        ]} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button type="submit" className="btn danger" disabled={!past || busy}>{tr('Больше не брать')}</button>
        </div>
      </form>
    </Dialog>
  );
}
