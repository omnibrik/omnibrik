// Сотрудник упёрся в предел просмотров: руководитель или администратор добавляет на сегодня.
import '../settings.css';
import { useState } from 'react';
import { Link, useRoute } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { VIEW_KINDS } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../../app/api';
import { Empty, Loading, PageHead } from '../../../ui/kit';
import { limitWords, type LimitHit } from './index';

export default function LimitPage() {
  const [, params] = useRoute('/guard/:id');
  const url = `/guard/limits/${params?.id}`;
  const { data: h, error } = useGet<LimitHit>(url);
  const [typed, setTyped] = useState<string | null>(null);
  const raise = useSend((extra: number) => api.post(`${url}/raise`, { extra }), { refresh: [url, '/guard/summary'], done: tr('Предел поднят до конца дня'), onDone: () => setTyped(null) });
  if (error) return <Empty title={tr('Страница не открылась')} text={error.message}><Link href="/" className="btn">{tr('На главную')}</Link></Empty>;
  if (!h) return <Loading />;
  const text = typed ?? String(h.dayLimit ?? h.hour ?? 10);
  const extra = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  const what = tr(VIEW_KINDS[h.kind]);
  return (
    <div className="page">
      <PageHead title={tr('Предел просмотров: {name}', { name: h.user })} about={tr('База «{base}»', { base: h.base })} />
      <dl className="panel guard-facts">
        <div><dt>{what}</dt><dd>{h.used.toLocaleString(locale())}</dd></div>
        <div><dt>{tr('Предел роли')}</dt><dd>{limitWords(h) || tr('Сейчас без предела')}</dd></div>
        {h.extra > 0 && <div><dt>{tr('Уже добавлено на сегодня')}</dt><dd>{h.extra.toLocaleString(locale())}</dd></div>}
      </dl>
      {h.mayRaise ? (
        <form className="form guard-raise" onSubmit={(e) => { e.preventDefault(); if (extra > 0 && !raise.isPending) raise.mutate(extra); }}>
          <label className="input-field">
            <span>{tr('Сколько добавить на сегодня')}</span>
            <input className="input" inputMode="numeric" value={text} aria-invalid={extra < 1 || undefined} onChange={(e) => setTyped(e.target.value)} />
            <small className="hint">{tr('Добавка прибавится и к пределу за час, и к пределу за день. Завтра снова будет предел роли.')}</small>
          </label>
          <button type="submit" className="btn primary" disabled={extra < 1 || raise.isPending}>{tr('Поднять предел')}</button>
        </form>
      ) : <p className="hint">{h.today ? tr('Поднять предел может руководитель сотрудника или администратор.') : tr('Этот день закончился, предел уже начался заново.')}</p>}
    </div>
  );
}
