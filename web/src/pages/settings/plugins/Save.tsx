// «Сохранить своё»: выбранные базы, процессы и разделы становятся файлом модуля без строк, заявок и секретов.
import { ChevronRight, Download } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { PartInfo } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import type { PluginFile } from '@crm/shared/plugin';
import { api, useGet, useSend } from '../../../app/api';
import { useBrand } from '../../../app/brand';
import { Empty, IconPicker, Loading, Toggle } from '../../../ui/kit';
import { Note } from '../api/parts';
import { Part, saveFile } from './parts';

const PARTS = ['processes', 'bases', 'sections', 'reports', 'calculators', 'papers'];
interface Saved { file: PluginFile; notes: string[] }

function Choose({ parts, value, onChange }: { parts: PartInfo[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="panel cfg-pick">
      {parts.map((p) => {
        const on = p.items.filter((i) => value.includes(`${p.key}.${i.key}`)).length;
        return (
          <details key={p.key} className="pm-choose" open={p.key === 'processes' || on > 0}>
            <summary><span>{p.title}</span><span className="hint">{on ? tr('{on} из {all}', { on, all: p.items.length }) : p.items.length}</span><ChevronRight size={16} className="cfg-arrow" aria-hidden="true" /></summary>
            <div className="cfg-pick-items">
              {p.items.map((i) => {
                const path = `${p.key}.${i.key}`;
                return <label key={path}><input type="checkbox" checked={value.includes(path)} onChange={(e) => onChange(e.target.checked ? [...value, path] : value.filter((x) => x !== path))} /><span>{i.name}</span></label>;
              })}
            </div>
          </details>
        );
      })}
    </div>
  );
}

export function Save() {
  const { data, error } = useGet<PartInfo[]>('/config/parts');
  const company = useBrand().name;
  const [pick, setPick] = useState<string[]>([]);
  const [f, setF] = useState({ id: '', name: '', about: '', version: '1.0.0', author: company, icon: 'package' });
  const [sign, setSign] = useState(true);
  const save = useSend(() => api.post<Saved>('/modules/save', { ...f, pick, sign }), { onDone: (r) => saveFile(JSON.stringify(r.file, null, 2), `${r.file.id}-${r.file.version}.json`) });
  if (error) return <Empty title={tr('Не загрузилось')} text={error.message} />;
  if (!data) return <Loading />;
  const parts = PARTS.flatMap((key) => data.filter((p) => p.key === key && p.allowed && p.items.length));
  const errors = save.error?.fields ?? {};
  const line = (key: 'id' | 'name' | 'version' | 'author', label: string, hint?: string, holder?: string) => (
    <label className="input-field">
      <span>{label}</span>
      <input className="input" value={f[key]} placeholder={holder} aria-invalid={!!errors[key] || undefined} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
      {errors[key] ? <small className="form-error" role="alert">{errors[key]}</small> : hint && <small className="hint">{hint}</small>}
    </label>
  );
  return (
    <form className="pm-save" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
      <p className="hint pm-about">{tr('Соберите то, что вы настроили, в один файл: его можно поставить в другой компании, передать коллегам или выложить в каталог. Строк, заявок, людей и секретов в файле не будет.')}</p>
      <Part title={tr('Что войдёт')} hint={tr('Достаточно выбрать главное: базы, роли и всё, без чего процесс не работает, добавятся сами.')}>{parts.length ? <Choose parts={parts} value={pick} onChange={setPick} /> : <p className="hint">{tr('Пока сохранять нечего: в системе нет ни баз, ни процессов.')}</p>}</Part>
      <Part title={tr('О модуле')}>
        <div className="form">
          {line('name', tr('Название'))}
          <label className="input-field">
            <span>{tr('Что он делает')}</span>
            <textarea className="input" maxLength={2000} value={f.about} aria-invalid={!!errors.about || undefined} onChange={(e) => setF({ ...f, about: e.target.value })} />
            {errors.about && <small className="form-error" role="alert">{errors.about}</small>}
          </label>
          {line('id', tr('Имя латиницей'), tr('Автор, точка, название. По этому имени система узнает обновление, поэтому потом его не меняют.'), 'company.sales')}
          <div className="pm-pair">{line('version', tr('Версия'), tr('Для обновления поднимите номер'))}{line('author', tr('Автор'))}</div>
          <details className="pm-icons"><summary>{tr('Значок')}</summary><IconPicker value={f.icon} onChange={(icon) => setF({ ...f, icon })} /></details>
          <Toggle on={sign} onChange={setSign}>{tr('Подписать ключом нашей компании: тогда обновления примутся только от нас')}</Toggle>
        </div>
      </Part>
      {save.error && !Object.keys(errors).length && <div className="cfg-problems" role="alert"><b>{tr('Сохранить не получилось')}</b><ul>{save.error.message.split('\n').map((x) => <li key={x}>{x}</li>)}</ul></div>}
      {save.data && !save.isPending && (
        <Note kind="warn">
          <b>{tr('Файл «{name}» скачан', { name: `${save.data.file.id}-${save.data.file.version}.json` })}</b>
          {save.data.notes.map((n) => <span key={n}>{n}</span>)}
          <span>{tr('Проверьте его на пробной копии или в другой системе, прежде чем отдавать.')}</span>
        </Note>
      )}
      <div className="row wrap"><button className="btn primary" disabled={!pick.length || !f.name.trim() || !f.id.trim() || !f.about.trim() || save.isPending}><Download size={16} /> {save.isPending ? tr('Собираем…') : tr('Сохранить файл модуля')}</button>{!pick.length && <span className="hint">{tr('Сначала отметьте, что войдёт')}</span>}</div>
      <p className="hint">{tr('Нужны свой код, страница или канал? Такой модуль пишет программист или ИИ-агент: примеры и описание лежат в папке examples/modules.')}</p>
    </form>
  );
}
