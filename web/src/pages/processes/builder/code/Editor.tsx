// Редактор кода. Загружается отдельно: нужен немногим, а весит больше остальной панели.
import { javascript } from '@codemirror/lang-javascript';
import { basicSetup, EditorView } from 'codemirror';
import { useEffect, useRef } from 'react';
import './code.css';

export default function Editor({ value, onChange, label, readOnly, tall }: { value: string; onChange: (text: string) => void; label: string; readOnly?: boolean; tall?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const send = useRef(onChange);
  send.current = onChange;
  useEffect(() => {
    const v = new EditorView({
      doc: value, parent: box.current!,
      extensions: [
        basicSetup, javascript(), EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
        ...(readOnly ? [EditorView.editable.of(false)] : []),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && u.view === view.current) send.current(u.state.doc.toString());
        }),
      ],
    });
    view.current = v;
    return () => v.destroy();
    // Новое значение снаружи подставляет эффект ниже, пересоздавать редактор ради него нельзя.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label, readOnly]);
  useEffect(() => {
    const v = view.current;
    const now = v?.state.doc.toString();
    if (!v || now === undefined || now === value) return;
    view.current = null;
    v.dispatch({ changes: { from: 0, to: now.length, insert: value } });
    view.current = v;
  }, [value]);
  return <div ref={box} className="code-editor" data-tall={tall || undefined} data-readonly={readOnly || undefined} />;
}
