// Чат и формы на сайте компании: где разрешены, код для вставки и как это выглядит.
import { Eye, X } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { ASK_CONTACT, type AskContact, type PortalSettings, type PortalSite } from '@crm/shared/portal';
import { Dialog, IconButton, NumberField, Picker, Select, Toggle } from '../../../ui/kit';
import { Code } from '../api/parts';
import type { PartProps } from './index';

type Theme = 'light' | 'dark' | 'auto';
const script = (home: string, attributes: string[]) => `<script async src="${home}/widget.js" ${attributes.join(' ')}></script>`;

export function Site({ world, s, set, errors, saved }: PartProps & { saved: PortalSettings }) {
  const home = new URL(world.url).origin;
  const { site } = s;
  const put = (patch: Partial<PortalSite>) => set({ site: { ...site, ...patch } });
  const [text, setText] = useState(site.sites.join('\n'));
  const [side, setSide] = useState<'right' | 'left'>('right');
  const [theme, setTheme] = useState<Theme>('light');
  const [shown, setShown] = useState<{ path: string; title: string } | null>(null);
  // Отменили правки или сервер привёл адреса к одному виду.
  if (text.split('\n').filter((x) => x.trim()).join('\n') !== site.sites.join('\n')) setText(site.sites.join('\n'));
  const extra = [...(theme === 'light' ? [] : [`data-theme="${theme}"`])];
  const forms = world.processes.filter((p) => p.form);
  const name = (id: string) => world.processes.find((p) => p.id === id)?.name ?? tr('Процесс не запускается по ссылке');
  const look = (path: string, title: string) => <button type="button" className="btn small" onClick={() => setShown({ path, title })}><Eye size={15} /> {tr('Посмотреть')}</button>;
  return (
    <div className="ps-parts">
      <section>
        <h2>{tr('На каких сайтах')}</h2>
        <label className="input-field">
          <span>{tr('Адреса сайтов')}</span>
          <textarea className="input" rows={3} spellCheck={false} autoCapitalize="none" placeholder="https://example.com" value={text} aria-invalid={!!errors.sites || undefined} onChange={(e) => { setText(e.target.value); put({ sites: e.target.value.split('\n').filter((x) => x.trim()) }); }} />
          {errors.sites ? <small className="form-error" role="alert">{errors.sites}</small> : <small className="hint">{tr('По одному в строке. Адрес с www и без него это разные адреса, https://*.example.com разрешает все поддомены. На других сайтах чат и форма не откроются.')}</small>}
        </label>
        <div className="ps-pair">
          <div className="input-field"><span>{tr('Вид⟨светлый или тёмный⟩')}</span><Select<Theme> label={tr('Вид⟨светлый или тёмный⟩')} value={theme} options={[{ value: 'light', label: tr('Светлый') }, { value: 'dark', label: tr('Тёмный') }, { value: 'auto', label: tr('Как у посетителя') }]} onChange={setTheme} /></div>
          <div className="input-field"><span>{tr('Где кнопка чата')}</span><Select label={tr('Где кнопка чата')} value={side} options={[{ value: 'right', label: tr('Справа внизу') }, { value: 'left', label: tr('Слева внизу') }]} onChange={setSide} /></div>
        </div>
        <p className="hint">{tr('Вид и место кнопки меняются в самом коде: после выбора скопируйте его заново.')}</p>
      </section>

      <section>
        <h2>{tr('Чат')}</h2>
        <Toggle on={site.chat} onChange={(chat) => put({ chat })}>{tr('Чат на сайте включён')}<small>{tr('Сообщения приходят во «Входящие», ответ посетитель видит в том же окне и на том же устройстве.')}</small></Toggle>
        {site.chat && (
          <>
            <label className="input-field"><span>{tr('Заголовок')}</span><input className="input" maxLength={80} placeholder={tr('Название компании')} value={site.title} onChange={(e) => put({ title: e.target.value })} /></label>
            <label className="input-field"><span>{tr('Первое сообщение')}</span><textarea className="input" rows={2} maxLength={2000} placeholder={tr('Здравствуйте! Напишите, чем помочь.')} value={site.hello} onChange={(e) => put({ hello: e.target.value })} /></label>
            <div className="input-field"><span>{tr('Когда спрашивать телефон или почту')}</span><Select<AskContact> label={tr('Когда спрашивать телефон или почту')} value={site.contact} options={(Object.keys(ASK_CONTACT) as AskContact[]).map((id) => ({ value: id, label: tr(ASK_CONTACT[id]) }))} onChange={(contact) => put({ contact })} /></div>
            <Toggle on={site.files} onChange={(files) => put({ files })}>{tr('Посетитель может прикладывать файлы')}</Toggle>
            <details className="ps-details">
              <summary>{tr('Дополнительно')}</summary>
              <div className="form">
                <div className="input-field"><span>{tr('Сколько дней без посещений виден прежний разговор')}</span><NumberField label={tr('Сколько дней без посещений виден прежний разговор')} max={3650} value={site.days} onChange={(days) => put({ days })} /><small className="hint">{tr('Потом посетитель начинает новый. Во «Входящих» старый остаётся.')}</small></div>
                <div className="input-field"><span>{tr('Новых посетителей с одного адреса в час')}</span><NumberField label={tr('Новых посетителей с одного адреса в час')} max={1000} value={site.visitors} onChange={(visitors) => put({ visitors })} /><small className="hint">{tr('Защита от спама. Если сайт открывают с одного адреса много людей, например в вузе, увеличьте.')}</small></div>
                <div className="input-field"><span>{tr('Сообщений одного посетителя в день')}</span><NumberField label={tr('Сообщений одного посетителя в день')} max={10_000} value={site.messages} onChange={(messages) => put({ messages })} /></div>
              </div>
            </details>
            {saved.site.chat ? (
              <div className="ps-code">
                <p className="hint">{tr('Вставьте этот код на каждую страницу сайта перед закрывающим тегом body.')}</p>
                <Code label={tr('Код чата')} text={script(home, ['data-chat', ...(side === 'left' ? ['data-side="left"'] : []), ...extra])} />
                {look('/embed/chat', tr('Чат'))}
              </div>
            ) : <p className="hint">{tr('Сохраните настройку, и здесь появится код для вставки.')}</p>}
          </>
        )}
      </section>

      <section>
        <h2>{tr('Формы')}</h2>
        <p className="hint">{tr('Форма запускает процесс, как и его ссылка. Подходят опубликованные процессы, которые начинаются по ссылке.')}</p>
        {site.forms.length > 0 && (
          <ul className="ps-forms">
            {site.forms.map((id) => {
              const token = forms.find((p) => p.id === id)?.form;
              return (
                <li key={id} className="ps-card">
                  <header><b>{name(id)}</b><IconButton label={tr('Убрать форму: {name}', { name: name(id) })} side="left" onClick={() => put({ forms: site.forms.filter((x) => x !== id) })}><X size={16} /></IconButton></header>
                  {!token ? <p className="hint">{tr('Процесс больше не запускается по ссылке, поэтому форма не открывается.')}</p> : saved.site.forms.includes(id) ? (
                    <div className="ps-code">
                      <p className="hint">{tr('Вставьте код туда, где на странице должна быть форма.')}</p>
                      <Code label={tr('Код формы «{name}»', { name: name(id) })} text={script(home, [`data-form="${token}"`, ...extra])} />
                      {look(`/embed/form/${token}`, name(id))}
                    </div>
                  ) : <p className="hint">{tr('Сохраните настройку, и здесь появится код для вставки.')}</p>}
                </li>
              );
            })}
          </ul>
        )}
        {errors.forms && <p className="form-error" role="alert">{errors.forms}</p>}
        {forms.some((p) => !site.forms.includes(p.id)) ? <Picker label={tr('Добавить форму')} placeholder={tr('Добавить форму')} value={[]} options={forms.filter((p) => !site.forms.includes(p.id)).map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => id && put({ forms: [...site.forms, id] })} />
          : !forms.length && <p className="hint">{tr('Таких процессов пока нет. В конструкторе у процесса выберите запуск «По ссылке» и опубликуйте его.')}</p>}
      </section>
      <Dialog open={!!shown} onOpenChange={(o) => !o && setShown(null)} title={shown?.title ?? ''} about={tr('Так это выглядит на сайте. Всё, что вы здесь отправите, придёт по-настоящему.')}>
        {shown && <iframe className="ps-frame" src={`${shown.path}?theme=${theme}`} title={shown.title} />}
      </Dialog>
    </div>
  );
}
