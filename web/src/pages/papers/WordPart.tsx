// Свой файл Word: загрузка, найденные метки, ошибки в них и подсказка, как их писать.
import { Check, Copy, Download, FileText, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { tableChoices, tableName, type PaperDef, type PaperIssue, type PaperWord } from '@crm/shared/papers';
import { TextField } from '../../ui/kit';
import { copy } from '../tasks/parts';
import { RowsBody, upload, useSetup } from './blocks';
import { Fold } from './parts';
import { nameOf, useSheet, useValues } from './values';

/** Все названия, которые можно написать в файле. Нажатие копирует метку. */
function Names() {
  const { def, world } = useSheet();
  const [text, setText] = useState('');
  const values = useValues();
  const choices = tableChoices(def, world);
  const words = text.trim().toLowerCase();
  const found = values.filter((v) => v.field.name.toLowerCase().includes(words));
  const tag = (name: string) => <button key={name} type="button" className="paper-tag" onClick={() => void copy(`{{${name}}}`, tr('Метка скопирована'))}>{`{{${name}}}`}<Copy size={13} /></button>;
  return (
    <details className="paper-names">
      <summary>{tr('Какие метки можно писать')}</summary>
      <div>
        <p className="hint">{tr('Напишите метку прямо в тексте Word там, где должно стоять значение: шрифт и цвет останутся вашими. Нажмите на метку, чтобы скопировать.')}</p>
        <TextField label={tr('Найти метку')} placeholder={tr('Найти метку')} value={text} onChange={setText} />
        <div className="paper-tags">{found.slice(0, 60).map((v) => tag(v.field.name))}{!found.length && <p className="hint">{tr('Ничего не нашлось')}</p>}</div>
        {found.length > 60 && <p className="hint">{tr('И ещё {n}: найдите по названию', { n: found.length - 60 })}</p>}
        {choices.length > 0 && (
          <>
            <p className="hint">{tr('Чтобы строка таблицы Word повторилась для каждой связанной строки, поставьте в её первую ячейку открывающую метку, а в последнюю закрывающую. Между ними пишите названия полей этих строк.')}</p>
            <div className="paper-tags">{choices.map((c) => <button key={c.name} type="button" className="paper-tag" onClick={() => void copy(`{{#${c.name}}}{{/${c.name}}}`, tr('Метка скопирована'))}>{`{{#${c.name}}} … {{/${c.name}}}`}<Copy size={13} /></button>)}</div>
          </>
        )}
      </div>
    </details>
  );
}

export function WordPart({ def, setWord, problems, check, busy }: { def: PaperDef; setWord: (w: PaperWord) => void; problems: PaperIssue[]; /** Прочитать метки загруженного файла. */ check: (file: string) => Promise<void>; busy: boolean }) {
  const setup = useSetup();
  const { world } = useSheet();
  const values = useValues();
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const word = def.word!;
  const about = def.source.kind === 'base' ? def.source.baseId : def.source.processId;
  const take = async (file: File) => {
    setLoading(true);
    const id = await upload(file);
    if (id) await check(id);
    setLoading(false);
  };
  const renamed = word.tags.filter((t) => { const now = nameOf(t.ref, values); return now && now !== t.name; });
  const n = word.tags.length + word.loops.reduce((s, l) => s + l.tags.length, 0);
  return (
    <section className="paper-panel">
      <h2>{tr('Файл Word')}</h2>
      {!about ? <p className="hint">{tr('Сначала выберите выше, о чём документ: от этого зависит, какие метки можно писать')}</p> : (
        <>
          <div className="row wrap">
            {word.file && <span className="paper-file"><FileText size={16} /> <span>{word.name}</span></span>}
            {word.file && <a className="btn small" href={`/api/files/${word.file}`} download={word.name}><Download size={14} /> {tr('Скачать')}</a>}
            <label className="btn small">{loading || busy ? tr('Читаем метки…') : word.file ? tr('Загрузить другой') : tr('Загрузить файл .docx')}<input type="file" hidden disabled={loading || busy} accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void take(f); }} /></label>
          </div>
          {problems.length > 0 && <ul className="paper-problems" role="alert">{problems.map((p) => <li key={p.text}><TriangleAlert size={15} /> {p.text}</li>)}</ul>}
          {word.file && !problems.length && !busy && n > 0 && <p className="paper-good"><Check size={16} /> {tr('{n|Найдена|Найдены|Найдено} {n} {n|метка|метки|меток}, все понятны', { n })}</p>}
          {renamed.map((t) => <p key={t.name} className="hint">{tr('Поле переименовали: метка «{name}» берёт значение из «{now}»', { name: t.name, now: nameOf(t.ref, values)! })}</p>)}
          {word.loops.length > 0 && (
            <ul className="paper-cards">
              {word.loops.map((l) => (
                <Fold key={l.name} title={tr('Повтор «{name}»', { name: l.name })} about={tableName(l.rows, world)} open={open === l.name} onOpen={() => setOpen(open === l.name ? null : l.name)}>
                  <RowsBody rows={l.rows} set={(p) => setWord({ ...word, loops: word.loops.map((x) => (x.name === l.name ? { ...x, rows: { ...x.rows, ...p } } : x)) })} />
                </Fold>
              ))}
            </ul>
          )}
          <Names />
          {setup && !setup.office && <p className="hint">{tr('PDF из своего файла Word здесь не получится: на сервере нет LibreOffice. Документ будет только в Word. Если нужен PDF, соберите шаблон из блоков или попросите администратора поставить LibreOffice.')}</p>}
        </>
      )}
    </section>
  );
}
