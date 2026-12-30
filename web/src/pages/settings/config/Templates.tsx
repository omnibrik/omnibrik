import { ArrowLeft, Download, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { ConfigDoc, TemplateInfo } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../../app/api';
import { ConfirmButton, Empty, Icon, Loading } from '../../../ui/kit';
import { download } from './file';
import { PlanView } from './PlanView';

/** Что внутри шаблона: разделы и названия. */
export function Contents({ template }: { template: TemplateInfo }) {
  return (
    <dl className="cfg-contents">
      {template.contents.filter((c) => c.names.length).map((c) => <div key={c.part}><dt>{c.title}</dt><dd>{c.names.join(', ')}</dd></div>)}
    </dl>
  );
}

function Card({ template: t, onBack }: { template: TemplateInfo; onBack: () => void }) {
  const [comparing, setComparing] = useState(false);
  const file = useSend(() => api.get<ConfigDoc>(`/config/templates/${t.id}`), { onDone: (doc) => download(doc, t.name) });
  const drop = useSend(() => api.del(`/config/templates/${t.id}`), { refresh: ['/config/templates'], done: tr('Шаблон удалён'), onDone: onBack });
  return (
    <section className="form cfg-card">
      <button type="button" className="link" onClick={onBack}><ArrowLeft size={15} /> {tr('Все шаблоны')}</button>
      <div><h2>{t.name}</h2>{t.about && <p className="hint">{t.about}</p>}</div>
      <Contents template={t} />
      {t.partial && <p className="hint">{tr('В шаблоне есть и то, что вам не открыто. Эти части здесь не показаны и от вашего имени не ставятся.')}</p>}
      {comparing ? (
        <PlanView target={{ templateId: t.id }} action={tr('Поставить шаблон')} onCancel={() => setComparing(false)} onApplied={() => setComparing(false)} />
      ) : (
        <div className="row wrap">
          <button type="button" className="btn primary" onClick={() => setComparing(true)}>{tr('Сравнить с моей системой')}</button>
          <button type="button" className="btn" disabled={file.isPending} onClick={() => file.mutate()}><Download size={16} /> {tr('Скачать файл')}</button>
          {!t.builtin && <ConfirmButton title={tr('Удалить шаблон «{name}»?', { name: t.name })} text={tr('Сама система не изменится. Вернуть шаблон нельзя.')} confirm={tr('Удалить')} onConfirm={() => drop.mutate()}><Trash2 size={16} /> {tr('Удалить')}</ConfirmButton>}
        </div>
      )}
    </section>
  );
}

export function Templates() {
  const { data, error } = useGet<TemplateInfo[]>('/config/templates');
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <Empty title={tr('Шаблоны не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const chosen = data.find((t) => t.id === open);
  if (chosen) return <Card key={chosen.id} template={chosen} onBack={() => setOpen(null)} />;
  const list = (own: boolean) => (
    <div className="panel cfg-templates">
      {data.filter((t) => t.builtin !== own).map((t) => (
        <button key={t.id} type="button" onClick={() => setOpen(t.id)}><Icon name={t.icon} /><span><b>{t.name}</b>{t.about && <small>{t.about}</small>}</span></button>
      ))}
    </div>
  );
  return (
    <div className="settings-parts">
      <section>
        <h2>{tr('Мои шаблоны')}</h2>
        {data.some((t) => !t.builtin) ? list(true) : <p className="hint">{tr('Здесь появятся шаблоны, которые вы сохраните из своей системы. Это делается на вкладке «Перенос».')}</p>}
      </section>
      <section>
        <h2>{tr('Готовые')}</h2>
        <p className="hint cfg-under">{tr('Шаблон дополняет систему и ничего не удаляет. Перед установкой видно каждое изменение.')}</p>
        {list(false)}
      </section>
    </div>
  );
}
