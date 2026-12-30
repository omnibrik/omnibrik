// Файл выпуска уходит на сервер кусками: видно, сколько загружено, а прокси перед CRM не отказывает из-за размера.
import { FileUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import { api, ApiFail, useSend } from '../../../app/api';
import { size } from './words';

const BIG = 8 * 1024 * 1024;
/** Столько пропускает даже прокси, который никто не настраивал. */
const SMALL = 900 * 1024;
const TRIES = 4;
const uuid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

export async function sendRelease(file: File, onDone: (bytes: number) => void): Promise<{ version: string }> {
  const id = uuid();
  let [at, step, tries] = [0, BIG, 0];
  for (;;) {
    const part = file.slice(at, at + step);
    const last = at + part.size >= file.size;
    const form = new FormData();
    form.append('file', part, file.name);
    try {
      const { version } = await api.post<{ version: string | null }>(`/system/releases?id=${id}&at=${at}&last=${last ? 1 : 0}`, form);
      at += part.size;
      tries = 0;
      onDone(at);
      if (last) return { version: version! };
    } catch (e) {
      const fail = e instanceof ApiFail ? e : null;
      // Отказал не сервер, а прокси перед ним: у ответа нет нашего объяснения. Пробуем куски поменьше.
      if (fail?.status === 413 && fail.code !== 'large' && step > SMALL) step = SMALL;
      // Связь моргнула: тот же кусок ещё раз.
      else if (fail?.status === 0 && ++tries < TRIES) await new Promise((done) => setTimeout(done, 2000 * tries));
      else throw e;
    }
  }
}

/** Кнопка «Выбрать файл» с ходом загрузки. */
export function UploadRelease({ children, primary, onDone }: { children: ReactNode; primary?: boolean; onDone?: (version: string) => void }) {
  const [state, setState] = useState<{ done: number; total: number } | null>(null);
  const send = useSend((file: File) => {
    setState({ done: 0, total: file.size });
    return sendRelease(file, (done) => setState({ done, total: file.size })).finally(() => setState(null));
  }, { refresh: ['/system'], done: tr('Файл принят, подпись верна'), onDone: ({ version }) => onDone?.(version) });
  return (
    <span className="sys-upload">
      <label className={primary ? 'btn primary' : 'btn'} aria-disabled={send.isPending || undefined}>
        <FileUp size={16} aria-hidden="true" /> {send.isPending ? tr('Загружаем…') : children}
        <input type="file" accept=".tar" className="sys-file" disabled={send.isPending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) send.mutate(f); }} />
      </label>
      {state && (
        <span className="sys-progress">
          <progress max={state.total} value={state.done} aria-label={tr('Ход загрузки')} />
          <small>{state.done < state.total ? tr('{done} из {total}', { done: size(state.done), total: size(state.total) }) : tr('Проверяем подпись')}</small>
        </span>
      )}
    </span>
  );
}
