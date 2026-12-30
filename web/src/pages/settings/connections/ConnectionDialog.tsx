import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { ConnectionView, ToolView } from '@crm/shared/service';
import { api, useSend } from '../../../app/api';
import { Dialog, Pill, Radios, TextField } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Copy, FieldError, Note, when } from '../api/parts';
import { ConnectionState } from '.';

const FRESH = ['/connections'];

function Tool({ t, on, onChange }: { t: ToolView; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <li>
      <label className="toggle">
        <input type="checkbox" checked={on} disabled={t.gone} onChange={(e) => onChange(e.target.checked)} />
        <span>
          <b>{t.title}</b>
          <span className="tool-marks">
            {t.gone ? <Pill color="red">{tr('Сервис его убрал')}</Pill> : <Pill color={t.changes ? 'orange' : 'green'}>{t.destroys ? tr('Может удалять данные') : t.changes ? tr('Меняет данные') : tr('Только читает')}</Pill>}
            {t.fresh && <Pill color="blue">{tr('Новый')}</Pill>}
          </span>
          {t.about && <small>{t.about}</small>}
          {t.news.length > 0 && <small className="api-bad">{t.allowed ? tr('Изменился с тех пор, как его разрешили: {list}', { list: t.news.join(', ') }) : tr('Изменился и поэтому выключен: {list}', { list: t.news.join(', ') })}</small>}
        </span>
      </label>
      {t.fields.length > 0 && (
        <details>
          <summary>{tr('Что в него передают: {n}', { n: t.fields.length })}</summary>
          <ul>{t.fields.map((f) => <li key={f.name}><b>{f.name}</b>{f.required && <i className="must">*</i>}{f.hint && <small>{f.hint}</small>}</li>)}</ul>
        </details>
      )}
    </li>
  );
}

function Tools({ c }: { c: ConnectionView }) {
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [search, setSearch] = useState('');
  const now = picked ?? new Set(c.tools.filter((t) => t.allowed && !t.gone).map((t) => t.name));
  const save = useSend(() => api.put(`/connections/${c.id}/tools`, { allowed: c.tools.filter((t) => !t.gone && now.has(t.name)).map((t) => t.name) }), { refresh: FRESH, done: tr('Выбор сохранён'), onDone: () => setPicked(null) });
  const q = search.trim().toLowerCase();
  const list = c.tools.filter((t) => !q || `${t.title} ${t.name} ${t.about}`.toLowerCase().includes(q));
  const reads = c.tools.filter((t) => !t.gone && !t.changes && !now.has(t.name));
  const set = (names: string[], on: boolean) => setPicked(() => { const next = new Set(now); names.forEach((n) => (on ? next.add(n) : next.delete(n))); return next; });
  // Сохранить можно и без перемен: так администратор подтверждает, что новое и изменившееся он видел.
  const decide = c.tools.some((t) => t.fresh || t.gone || t.news.length > 0);
  if (!c.tools.length) return c.status === 'ok' ? <p className="hint">{tr('Сервис ответил, но инструментов у него нет.')}</p> : null;
  return (
    <section className="card-block">
      <h3>{tr('Какие инструменты разрешить')}</h3>
      <p className="hint">{tr('В процессах работают только отмеченные. Новые инструменты сервиса сами не включаются.')}</p>
      {c.tools.length > 12 && <TextField label={tr('Найти инструмент')} placeholder={tr('Найти инструмент')} value={search} onChange={setSearch} />}
      <ul className="tool-list panel">{list.map((t) => <Tool key={t.name} t={t} on={!t.gone && now.has(t.name)} onChange={(on) => set([t.name], on)} />)}</ul>
      {!list.length && <p className="hint">{tr('Ничего не нашлось')}</p>}
      <div className="card-actions">
        <button type="button" className="btn primary" disabled={(!picked && !decide) || save.isPending} onClick={() => save.mutate()}>{tr('Сохранить выбор')}</button>
        {reads.length > 0 && <button type="button" className="btn" onClick={() => set(reads.map((t) => t.name), true)}>{tr('Отметить все, что только читают')}</button>}
      </div>
    </section>
  );
}

export function ConnectionDialog({ c, back, inner, onClose, onMade }: { c: ConnectionView | null; back: string; inner: string[]; onClose: () => void; onMade: (id: string) => void }) {
  const [f, setF] = useState(() => ({ name: c?.name ?? '', about: c?.about ?? '', url: c?.url ?? '', auth: c?.auth ?? ('none' as ConnectionView['auth']), header: c?.header ?? 'Authorization', key: '', clientId: c?.clientId ?? '', clientSecret: '' }));
  const set = (patch: Partial<typeof f>) => setF((old) => ({ ...old, ...patch }));
  const check = useSend((id: string) => api.post<ConnectionView>(`/connections/${id}/check`), { refresh: FRESH, onDone: (r) => r.status === 'ok' && say(tr('Сервис ответил')) });
  const login = useSend((id: string) => api.post<{ url: string }>(`/connections/${id}/login`), { onDone: (r) => window.location.assign(r.url) });
  const save = useSend(
    async () => {
      const { key, clientSecret, ...rest } = f;
      const body = { ...rest, ...(f.auth === 'key' && key ? { key } : {}), ...(f.auth === 'oauth' && clientSecret ? { clientSecret } : {}) };
      return c ? api.patch<{ id?: string }>(`/connections/${c.id}`, body) : api.post<{ id?: string }>('/connections', body);
    },
    {
      refresh: FRESH,
      onDone: (r) => {
        const id = r.id ?? c!.id;
        set({ key: '', clientSecret: '' });
        if (!c) onMade(id);
        // Сервис без входа проверяется сразу: человек видит инструменты, а не пустую карточку.
        if (f.auth !== 'oauth') check.mutate(id);
        else say(tr('Сохранено. Теперь войдите в сервис'));
      },
    },
  );
  const restore = useSend(() => api.post(`/connections/${c!.id}/restore`), { refresh: FRESH });
  const remove = useSend(() => api.del(`/connections/${c!.id}`), { refresh: FRESH, onDone: () => { say(tr('Сервис отключён, его ключ стёрт'), () => restore.mutate()); onClose(); } });
  const error = (k: string) => <FieldError fields={save.error?.fields} k={k} />;
  const oauth = f.auth === 'oauth';
  const dirty = !c || f.name !== c.name || f.about !== c.about || f.url !== c.url || f.auth !== c.auth || f.header !== c.header || f.clientId !== c.clientId || !!f.key || !!f.clientSecret;
  return (
    <Dialog side open onOpenChange={(o) => !o && onClose()} title={c ? c.name : tr('Новый сервис')}>
      <div className="api-card">
        {c && (
          <>
            <div className="row wrap"><ConnectionState c={c} />{c.checkedAt && <small className="hint">{tr('Проверен {when}', { when: when(c.checkedAt) })}</small>}</div>
            {c.error && <Note kind="danger">{c.error}</Note>}
            {c.status === 'login' && !c.error && <p className="hint">{tr('Вы перейдёте на страницу сервиса, разрешите доступ и вернётесь сюда. Пароль от сервиса система не узнает.')}</p>}
            <div className="card-actions">
              {c.auth === 'oauth' && <button type="button" className={c.status === 'login' ? 'btn primary' : 'btn'} disabled={login.isPending} onClick={() => login.mutate(c.id)}>{c.status === 'login' ? tr('Войти в сервис') : tr('Войти заново')}</button>}
              {c.status !== 'login' && <button type="button" className="btn" disabled={check.isPending} onClick={() => check.mutate(c.id)}>{check.isPending ? tr('Проверяем…') : tr('Проверить')}</button>}
            </div>
            <Tools c={c} />
          </>
        )}
        <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {c && <h3>{tr('Адрес и доступ')}</h3>}
          <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus={!c} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={tr('Например, Доставка')} />{error('name')}</label>
          <label className="input-field">
            <span>{tr('Адрес сервера MCP')}</span>
            <input className="input" type="url" inputMode="url" spellCheck={false} value={f.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/mcp" />
            <small className="hint">{inner.length ? tr('Его дают в справке сервиса. Из внутренней сети разрешены: {list}', { list: inner.join(', ') }) : tr('Его дают в справке сервиса, в разделе про MCP')}</small>
            {error('url')}
          </label>
          <div className="input-field">
            <span>{tr('Как сервис узнает вашу компанию')}</span>
            <Radios label={tr('Как сервис узнает вашу компанию')} value={f.auth} onChange={(auth) => set({ auth })} options={[
              { value: 'none', label: tr('Никак, сервис открыт всем') }, { value: 'key', label: tr('По ключу'), hint: tr('Ключ создают в личном кабинете сервиса') },
              { value: 'oauth', label: tr('Через вход в сервис'), hint: tr('Сервис сам спросит, можно ли дать доступ') },
            ]} />
          </div>
          {f.auth === 'key' && (
            <>
              <label className="input-field">
                <span>{c?.hasKey ? tr('Новый ключ') : tr('Ключ')}</span>
                <input className="input" type="password" autoComplete="new-password" value={f.key} onChange={(e) => set({ key: e.target.value })} placeholder={c?.hasKey ? tr('Ключ сохранён. Впишите новый, чтобы заменить') : ''} />
                <small className="hint">{tr('Хранится зашифрованным. Посмотреть его потом не сможет никто, только заменить')}</small>
                {error('key')}
              </label>
              <label className="input-field">
                <span>{tr('В каком заголовке его передавать')}</span>
                <input className="input" spellCheck={false} value={f.header} onChange={(e) => set({ header: e.target.value })} />
                <small className="hint">{tr('Почти всегда Authorization. Другой нужен, только если так написано в справке сервиса')}</small>
                {error('header')}
              </label>
            </>
          )}
          {oauth && (
            <details className="more">
              <summary>{tr('Сервис просит заранее завести приложение')}</summary>
              <div className="form">
                <p className="hint">{tr('Обычно это не нужно. Если сервис просит, заведите у него приложение, укажите этот адрес возврата и перенесите сюда номер и секрет приложения.')}</p>
                <div className="row wrap"><code>{back}</code><Copy text={back} /></div>
                <label className="input-field"><span>{tr('Номер приложения')} (client id)</span><input className="input" spellCheck={false} value={f.clientId} onChange={(e) => set({ clientId: e.target.value })} />{error('clientId')}</label>
                <label className="input-field"><span>{tr('Секрет приложения')} (client secret)</span><input className="input" type="password" autoComplete="new-password" value={f.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} />{error('clientSecret')}</label>
              </div>
            </details>
          )}
          <label className="input-field"><span>{tr('Для чего он нужен')}</span><textarea className="input" rows={2} value={f.about} onChange={(e) => set({ about: e.target.value })} />{error('about')}</label>
          {!!c?.usedIn.length && <p className="hint">{tr('Используют: {list}. Без сервиса эти процессы остановятся на его шаге.', { list: c.usedIn.map((n) => tr('«{n}»', { n })).join(', ') })}</p>}
          <div className="dialog-actions spread">
            {c && <button type="button" className="btn" disabled={remove.isPending} onClick={() => remove.mutate()}>{tr('Отключить')}</button>}
            <button className="btn primary" disabled={!f.name.trim() || !f.url.trim() || (f.auth === 'key' && !f.key && !c?.hasKey) || !dirty || save.isPending || check.isPending}>{save.isPending || check.isPending ? tr('Проверяем…') : c ? tr('Сохранить') : oauth ? tr('Дальше') : tr('Подключить')}</button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
