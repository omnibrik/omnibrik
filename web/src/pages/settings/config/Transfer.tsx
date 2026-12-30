// Выгрузить настройку в файл или шаблон и загрузить чужую.
import { ChevronRight, Download, FileUp, Save } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { ConfigDoc, PartInfo } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../app/api';
import { useBrand } from '../../../app/brand';
import { Dialog, Empty, Loading, Radios } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { download, readFile } from './file';
import { PlanView } from './PlanView';

function Pick({ parts, value, onChange }: { parts: PartInfo[]; value: Set<string>; onChange: (v: Set<string>) => void }) {
  const flip = (on: boolean, ...keys: string[]) => {
    const next = new Set(value);
    for (const k of keys) if (on) next.add(k); else next.delete(k);
    onChange(next);
  };
  return (
    <div className="panel cfg-pick">
      {parts.map((p) => {
        const keys = p.single ? [p.key] : p.items.map((i) => `${p.key}.${i.key}`);
        const on = keys.filter((k) => value.has(k)).length;
        const box = (
          <input type="checkbox" aria-label={p.title} checked={on > 0 && on === keys.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < keys.length; }} onChange={(e) => flip(e.target.checked, ...keys)} />
        );
        if (p.single) return <label key={p.key} className="cfg-pick-row">{box}<span>{p.title}</span></label>;
        return (
          <div key={p.key} className="cfg-pick-part">
            {box}
            <details>
              <summary><span>{p.title}</span><span className="hint">{on ? tr('{on} из {all}', { on, all: keys.length }) : keys.length}</span><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /></summary>
              <div className="cfg-pick-items">
                {p.items.map((i) => (
                  <label key={i.key}><input type="checkbox" checked={value.has(`${p.key}.${i.key}`)} onChange={(e) => flip(e.target.checked, `${p.key}.${i.key}`)} /><span>{i.name}</span></label>
                ))}
              </div>
            </details>
          </div>
        );
      })}
    </div>
  );
}

function SaveTemplate({ pick, onClose }: { pick?: string[]; onClose: () => void }) {
  const [f, setF] = useState({ name: '', about: '' });
  const save = useSend(() => api.post('/config/templates', { ...f, pick }), { refresh: ['/config/templates'], done: tr('Шаблон сохранён'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Сохранить как шаблон')} about={tr('Шаблон хранит только устройство: без людей, строк, операций и паролей.')}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="input-field"><span>{tr('Для чего он')}</span><textarea className="input" maxLength={1000} value={f.about} onChange={(e) => setF({ ...f, about: e.target.value })} /></label>
        {save.error && <small className="form-error" role="alert">{save.error.message}</small>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button className="btn primary" disabled={!f.name.trim() || save.isPending}>{tr('Сохранить шаблон')}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function Transfer() {
  const brand = useBrand();
  const { data, error } = useGet<PartInfo[]>('/config/parts');
  const [mode, setMode] = useState<'all' | 'some'>('all');
  const [chosen, setChosen] = useState(new Set<string>());
  const [saving, setSaving] = useState(false);
  const [file, setFile] = useState<{ doc: ConfigDoc; label: string } | null>(null);
  const pick = mode === 'all' ? undefined : [...chosen];
  const out = useSend(() => api.post<ConfigDoc>('/config/export', { pick, name: brand.name }), { onDone: (doc) => download(doc, tr('{name}, настройка от {date}', { name: brand.name, date: new Date().toISOString().slice(0, 10) })) });

  if (file) {
    return (
      <section className="cfg-card">
        <h2>{tr('Что изменит файл «{name}»', { name: file.label })}</h2>
        <PlanView target={file} action={tr('Применить')} onCancel={() => setFile(null)} onApplied={() => setFile(null)} />
      </section>
    );
  }
  if (error) return <Empty title={tr('Настройка не загрузилась')} text={error.message} />;
  if (!data) return <Loading />;
  const parts = data.filter((p) => p.allowed && (p.single || p.items.length));
  const closed = data.filter((p) => !p.allowed);
  const load = async (f: File | undefined) => {
    if (!f) return;
    try {
      const doc = await readFile(f);
      setFile({ doc, label: doc.name || f.name });
    } catch (e) {
      say((e as Error).message);
    }
  };
  return (
    <div className="settings-parts">
      <section className="form">
        <h2>{tr('Загрузить настройку')}</h2>
        <p className="hint">{tr('Выберите файл, выгруженный из этой или другой CRM. Сначала вы увидите, что изменится, и только потом решите, применять ли.')}</p>
        <label className="btn cfg-file"><FileUp size={16} /> {tr('Выбрать файл')}<input type="file" accept=".json,application/json" hidden onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ''; }} /></label>
      </section>
      <section className="form">
        <h2>{tr('Выгрузить настройку')}</h2>
        <p className="hint">{tr('В файл попадёт устройство системы: роли, базы, процессы. Сотрудников, строк, операций, паролей и ключей в нём нет.')}</p>
        <Radios
          label={tr('Что выгрузить')} value={mode} onChange={setMode}
          options={[{ value: 'all', label: tr('Всё') }, { value: 'some', label: tr('Выбрать'), hint: tr('То, без чего выбранное не работает, добавится само') }]}
          extra={{ some: <Pick parts={parts} value={chosen} onChange={setChosen} /> }}
        />
        {closed.length > 0 && <small className="hint">{tr('Не попадёт, потому что у вас нет прав: {names}', { names: closed.map((p) => p.title).join(', ') })}</small>}
        <div className="row wrap">
          <button type="button" className="btn primary" disabled={out.isPending || (pick && !pick.length)} onClick={() => out.mutate()}><Download size={16} /> {tr('Скачать файл')}</button>
          <button type="button" className="btn" disabled={pick && !pick.length} onClick={() => setSaving(true)}><Save size={16} /> {tr('Сохранить как шаблон')}</button>
        </div>
      </section>
      {saving && <SaveTemplate pick={pick} onClose={() => setSaving(false)} />}
    </div>
  );
}
