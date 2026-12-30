// Загрузка статей папкой Markdown или архивом.
import { FileUp, FolderUp } from 'lucide-react';
import { useRef, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { KbTree } from '@crm/shared/knowledge';
import { api, useSend } from '../../app/api';
import { Dialog, Picker, Toggle } from '../../ui/kit';
import { sectionOptions } from './data';

interface Loaded { created: number; updated: number; same: number; sections: number; files: number; lost: string[] }
/** Чужие программы кладут в папку служебное: его не отправляем. */
const useful = (f: File) => !(f.webkitRelativePath || f.name).split('/').some((x) => x.startsWith('.') || x === '__MACOSX');

export function FolderUpload({ tree, sectionId, onClose }: { tree: KbTree; sectionId?: string; onClose: () => void }) {
  const [section, setSection] = useState<string | null>(sectionId ?? null);
  const [publish, setPublish] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const zip = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const send = useSend(() => {
    const form = new FormData();
    // Пути идут первыми: сервер читает запрос по порядку.
    if (files.some((f) => f.webkitRelativePath)) form.append('paths', JSON.stringify(files.map((f) => f.webkitRelativePath || f.name)));
    for (const f of files) form.append('file', f);
    return api.post<Loaded>(`/knowledge/folder?publish=${publish ? 1 : 0}${section ? `&section=${section}` : ''}`, form);
  }, { refresh: ['/knowledge'] });
  const done = send.data;
  const pick = (list: FileList | null) => { setFiles([...(list ?? [])].filter(useful)); send.reset(); };
  const name = files[0]?.webkitRelativePath ? files[0].webkitRelativePath.split('/')[0] : files[0]?.name;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Загрузить статьи')} about={tr('Папка с файлами Markdown (.md) или её архив zip. Вложенные папки станут разделами, картинки рядом со статьями загрузятся вместе с ними.')}>
      {done ? (
        <div className="form co-form">
          <p>{done.created + done.updated + done.same > 0 ? tr('Новых статей: {created}, обновлено: {updated}, без изменений: {same}.', { created: done.created, updated: done.updated, same: done.same }) : tr('Статей в папке не нашлось.')} {done.files > 0 && tr('Картинок и файлов: {n}.', { n: done.files })}</p>
          {!publish && done.created + done.updated > 0 && <p className="hint">{tr('Статьи лежат черновиками. Читатели увидят каждую после публикации.')}</p>}
          {done.lost.length > 0 && <details><summary>{tr('Не нашлись файлы, на которые ведут ссылки: {n}', { n: done.lost.length })}</summary><ul className="facts">{done.lost.map((x) => <li key={x}>{x}</li>)}</ul></details>}
          <div className="dialog-actions"><button type="button" className="btn primary" onClick={onClose}>{tr('Готово')}</button></div>
        </div>
      ) : (
        <div className="form co-form">
          <div className="row wrap">
            <button type="button" className="btn" onClick={() => folder.current?.click()}><FolderUp size={16} /> {tr('Выбрать папку')}</button>
            <button type="button" className="btn" onClick={() => zip.current?.click()}><FileUp size={16} /> {tr('Выбрать архив')}</button>
          </div>
          {files.length > 0 && <p>{files[0].webkitRelativePath ? tr('Папка «{name}», файлов: {n}', { name, n: files.length }) : name}</p>}
          <div className="input-field"><span>{tr('В какой раздел')}</span><Picker label={tr('В какой раздел')} placeholder={tr('На верхний уровень')} required={!tree.manages} value={section ? [section] : []} options={sectionOptions(tree, (s) => s.write)} onChange={([id]) => setSection(id ?? null)} />
            <small className="hint">{tr('Статья с тем же названием в том же разделе обновится, а не появится второй раз')}</small></div>
          <Toggle on={publish} onChange={setPublish}>{tr('Сразу опубликовать')}</Toggle>
          <input ref={zip} type="file" hidden accept=".zip,.md,.markdown" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
          <input ref={folder} type="file" hidden multiple {...{ webkitdirectory: '' }} onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
          <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button type="button" className="btn primary" disabled={!files.length || send.isPending || (!section && !tree.manages)} onClick={() => send.mutate()}>{send.isPending ? tr('Загружаем…') : tr('Загрузить')}</button></div>
        </div>
      )}
    </Dialog>
  );
}
