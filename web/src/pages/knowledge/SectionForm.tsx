// Раздел: название, место и доступ. Доступ меняет только тот, кто управляет базой знаний.
import { useState, type FormEvent } from 'react';
import { EVERYONE, isNobody, NOBODY, type Audience } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import type { KbSection, KbTree } from '@crm/shared/knowledge';
import { api, useSend } from '../../app/api';
import { Dialog, Picker, Radios, TextField } from '../../ui/kit';
import { RolesAndTeams } from '../company/Audience';
import { branches, flat, sectionOptions } from './data';

export function SectionForm({ tree, section, parentId, onClose }: { tree: KbTree; section?: KbSection; parentId?: string | null; onClose: () => void }) {
  const [name, setName] = useState(section?.name ?? '');
  const [parent, setParent] = useState<string | null>(section ? section.parentId : (parentId ?? null));
  const [readers, setReaders] = useState<Audience | null>(section?.readers ?? null);
  const [writers, setWriters] = useState<Audience>(section?.writers ?? NOBODY);
  // Раздел нельзя положить в самого себя и в то, что внутри него.
  const inside = section ? flat(branches(tree)).find((b) => b.id === section.id) : undefined;
  const banned = new Set(inside ? flat([inside]).map((b) => b.id) : []);
  const limited = !!readers && !readers.everyone;
  const save = useSend(() => {
    const body = { name: name.trim(), parentId: parent, ...(tree.manages ? { readers, writers } : {}) };
    return section ? api.patch(`/knowledge/sections/${section.id}`, body) : api.post('/knowledge/sections', body);
  }, { refresh: ['/knowledge'], onDone: onClose });
  const errors = save.error?.fields ?? {};
  const submit = (e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={section ? tr('Настройка раздела') : tr('Новый раздел')}>
      <form className="form co-form" onSubmit={submit}>
        <div className="input-field"><span>{tr('Название')}</span><TextField label={tr('Название')} placeholder={tr('Например, «Отдел продаж»')} value={name} onChange={setName} />{errors.name && <small className="form-error" role="alert">{errors.name}</small>}</div>
        {tree.manages && (
          <>
            <div className="input-field"><span>{tr('Где лежит')}</span><Picker label={tr('Где лежит')} placeholder={tr('На верхнем уровне')} value={parent ? [parent] : []} options={sectionOptions(tree, (s) => !banned.has(s.id))} onChange={([id]) => setParent(id ?? null)} />{errors.parentId && <small className="form-error" role="alert">{errors.parentId}</small>}</div>
            <div className="input-field">
              <span>{tr('Кто читает')}</span>
              <Radios label={tr('Кто читает')} value={limited ? 'some' : 'all'} onChange={(v) => setReaders(v === 'some' ? NOBODY : null)}
                options={[{ value: 'all', label: parent ? tr('Все, кому открыт раздел выше') : tr('Вся компания') }, { value: 'some', label: tr('Только выбранные роли и команды'), hint: tr('Остальные не увидят ни статей, ни названия раздела') }]}
                extra={{ some: <RolesAndTeams value={readers ?? NOBODY} onChange={setReaders} /> }} />
              {errors.readers && <small className="form-error" role="alert">{errors.readers}</small>}
            </div>
            <div className="input-field"><span>{tr('Кто пишет')}</span>
              <Radios label={tr('Кто пишет')} value={writers.everyone ? 'all' : 'some'} onChange={(v) => setWriters(v === 'all' ? EVERYONE : NOBODY)}
                options={[{ value: 'some', label: tr('Выбранные роли и команды') }, { value: 'all', label: tr('Все, кто читает') }]} extra={{ some: <RolesAndTeams value={writers} onChange={setWriters} /> }} />
              <small className="hint">{isNobody(writers) ? tr('Сейчас писать могут только те, кто управляет базой знаний') : tr('Те, кто управляет базой знаний, пишут во всех разделах')}</small>
            </div>
          </>
        )}
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="submit" className="btn primary" disabled={save.isPending || !name.trim()}>{section ? tr('Сохранить') : tr('Создать')}</button></div>
      </form>
    </Dialog>
  );
}
