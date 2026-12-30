// Прошлые редакции: что изменилось и возврат старого текста.
import { useState } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { articleUrl, type KbArticle, type KbVersion } from '@crm/shared/knowledge';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Loading, Segmented } from '../../ui/kit';
import { say } from '../../ui/toast';
import { clock } from '../talk/parts';
import { Diff } from './Diff';

const nameOf = (v: KbVersion) => (v.no === null ? tr('Черновик, поверх которого записали другой') : tr('Редакция {n}', { n: v.no }));
export function Versions({ a, onClose }: { a: KbArticle; onClose: () => void }) {
  const d = useDirectory();
  const [, go] = useLocation();
  const url = `/knowledge/articles/${a.id}/versions`;
  const { data, error } = useGet<KbVersion[]>(url);
  const [picked, setPicked] = useState<string | null>(null);
  const [mode, setMode] = useState<'then' | 'now'>('then');
  const id = picked ?? data?.[0]?.id ?? null;
  const v = data?.find((x) => x.id === id);
  // Предыдущая редакция: ближайшая более старая опубликованная.
  const before = data?.slice(data.findIndex((x) => x.id === id) + 1).find((x) => x.no !== null);
  const text = useGet<{ title: string; text: string }>(id && `${url}/${id}`);
  const old = useGet<{ title: string; text: string }>(mode === 'then' && before ? `${url}/${before.id}` : null);
  const back = useSend(() => api.post(`${url}/${id}/restore`), { refresh: ['/knowledge'], onDone: () => { onClose(); say(tr('Старый текст вернулся в черновик. Проверьте и опубликуйте')); go(`${articleUrl(a.id)}/edit`); } });
  const now = a.draft ?? { title: a.title, text: a.text };
  const same = !!text.data && text.data.title === now.title && text.data.text === now.text;
  return (
    <Dialog open side wide onOpenChange={(o) => !o && onClose()} title={tr('Прошлые редакции')}>
      {error && <p className="hint">{error.message}</p>}
      {!data && !error && <Loading />}
      {data?.length === 0 && <p className="hint">{tr('Редакции появятся после первой публикации.')}</p>}
      {v && (
        <div className="kb-versions">
          <ul>{data!.map((x) => <li key={x.id}><button type="button" aria-current={x.id === id || undefined} onClick={() => setPicked(x.id)}><b>{nameOf(x)}</b><small>{clock(x.at)}{x.authorId && `, ${d.user(x.authorId)?.name ?? ''}`}</small></button></li>)}</ul>
          <div>
            <Segmented label={tr('С чем сравнить')} value={mode} onChange={setMode} options={[{ value: 'then', label: tr('Что изменили тогда') }, { value: 'now', label: tr('Чем отличается от нынешней') }]} />
            {!text.data || (mode === 'then' && before && !old.data) ? <Loading /> : <Diff before={mode === 'now' ? text.data : (old.data && before ? old.data : { title: text.data.title, text: '' })} after={mode === 'now' ? now : text.data} />}
            <button type="button" className="btn" disabled={back.isPending || !text.data || same} onClick={() => back.mutate()}>{same ? tr('Это нынешний текст') : tr('Вернуть этот текст')}</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
