// Ключи приложения: без них мост Телеграма не запускается. Компания получает их у самого Телеграма один раз, на все аккаунты. Инструкция для того, кто видит такой сайт впервые, и поля прямо в ней.
// Вписанный App api_hash больше не показывается нигде, даже тому, кто его вписал: его можно только заменить.
import { ArrowLeftRight, ExternalLink, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { dateText, tr } from '@crm/shared/i18n';
import { PROJECT } from '@crm/shared/project';
import type { BridgesPage, BridgeView, SetBridgeApp } from '@crm/shared/upgrade/bridges';
import { api, useSend } from '../../../app/api';
import { ConfirmButton, Dialog } from '../../../ui/kit';
import { PAGE } from './Account';

/** Сразу после входа сайт откроет нужную страницу. */
const SITE = 'https://my.telegram.org/auth?to=apps';
const HASH = /^[0-9a-f]{32}$/;
const NUMBER = /^\d{1,10}$/;
interface Typed { id: string; hash: string }
/** Копируют вместе с названием строки и пробелами: лишнее по краям не ошибка. */
const clean = (x: Typed): Typed => ({ id: x.id.replace(/^\s*(app\s+)?api_id\s*:?/i, '').trim(), hash: x.hash.replace(/^\s*(app\s+)?api_hash\s*:?/i, '').trim().toLowerCase() });
const swapped = (x: Typed): boolean => HASH.test(x.id.toLowerCase()) && NUMBER.test(x.hash);
/** Что поправить, пока ключи не ушли на сервер: он проверяет то же самое, но ответ рядом с полем быстрее. */
function wrongIn(x: Typed): Partial<Typed> {
  const id = Number(x.id);
  return {
    ...(!x.id ? { id: tr('Впишите число из строки App api_id') } : !NUMBER.test(x.id) || id < 1 || id > 2 ** 31 - 1 ? { id: tr('App api_id это число, обычно из 7 или 8 цифр. Скопируйте его целиком') } : {}),
    ...(!x.hash ? { hash: tr('Впишите значение из строки App api_hash') } : HASH.test(x.hash) ? {} : { hash: /^[0-9a-f]+$/.test(x.hash) ? tr('В App api_hash ровно 32 знака, а здесь {n}. Скопируйте его целиком', { n: x.hash.length }) : tr('App api_hash это 32 знака: цифры и латинские буквы от a до f. Скопируйте его целиком') }),
  };
}

/** again: ключи уже есть, и их меняют. */
export function KeysForm({ b, again, onDone, onBack }: { b: BridgeView; again: boolean; onDone: () => void; onBack?: () => void }) {
  const [typed, setTyped] = useState<Typed>({ id: '', hash: '' });
  const [wrong, setWrong] = useState<Partial<Typed>>({});
  const save = useSend(() => { const x = clean(typed); return api.put<BridgesPage>(`/bridges/${b.net}/app`, { id: Number(x.id), hash: x.hash } satisfies SetBridgeApp); }, { refresh: PAGE, onDone: () => { setTyped({ id: '', hash: '' }); onDone(); } });
  const set = (p: Partial<Typed>) => { setTyped({ ...typed, ...p }); setWrong({ ...wrong, ...Object.fromEntries(Object.keys(p).map((k) => [k, undefined])) }); save.reset(); };
  const mixed = swapped(clean(typed));
  const why = (k: keyof Typed): string | undefined => wrong[k] ?? save.error?.fields[k];
  const line = (k: keyof Typed) => !mixed && why(k) && <small className="form-error" role="alert">{why(k)}</small>;
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending || mixed) return;
    const bad = wrongIn(clean(typed));
    setWrong(bad);
    if (!Object.keys(bad).length) return save.mutate();
    (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>(`[name="${bad.id ? 'app-id' : 'app-hash'}"]`)?.focus();
  };
  const fields = (
    <>
      <label className="input-field"><span>App api_id</span><input className="input" name="app-id" inputMode="numeric" autoComplete="off" spellCheck={false} placeholder={tr('Число')} value={typed.id} onChange={(e) => set({ id: e.target.value })} aria-invalid={mixed || !!why('id') || undefined} />{line('id')}</label>
      <label className="input-field"><span>App api_hash</span><input className="input" name="app-hash" type="password" autoComplete="new-password" spellCheck={false} placeholder={again ? tr('Новое значение, 32 знака') : tr('32 знака')} value={typed.hash} onChange={(e) => set({ hash: e.target.value })} aria-invalid={mixed || !!why('hash') || undefined} />{line('hash')}</label>
      {mixed && <div className="channel-mixed" role="alert"><p className="form-error">{tr('Похоже, значения перепутаны местами: число это App api_id.')}</p><button type="button" className="btn small" onClick={() => set({ id: clean(typed).hash, hash: clean(typed).id })}><ArrowLeftRight size={14} /> {tr('Поменять местами')}</button></div>}
      {save.error && !save.error.fields.id && !save.error.fields.hash && <p className="form-error" role="alert">{save.error.message}</p>}
      <p>{tr('Никому не пересылайте их: с ними чужая программа сможет назваться вашей. CRM хранит App api_hash зашифрованным и больше не показывает.')}</p>
    </>
  );
  const site = <a className="link" href={SITE} target="_blank" rel="noreferrer">my.telegram.org <ExternalLink size={14} /></a>;
  const steps = (
    <ol className="channel-steps">
      <li><h3>{tr('Войдите на сайт Телеграма для программ')}</h3><p>{tr('Сайт официальный, на английском. Впишите телефон своего аккаунта с плюсом и кодом страны и нажмите Next. Код придёт сообщением в сам Телеграм, не по SMS: впишите его на том же сайте.')}</p>{site}</li>
      <li><h3>{tr('Откройте API development tools')}</h3><p>{tr('Если форма из следующего шага открылась сама, нажимать ничего не нужно.')}</p><p>{tr('На этот телефон ключи уже получали? Сайт сразу их покажет: пропустите шаги 3 и 4.')}</p></li>
      <li><h3>{tr('Заполните три поля')}</h3><p>{tr('App title: название компании или «{name}», но без слова Telegram.', { name: PROJECT })}</p><p>{tr('Short name: любое слово латиницей от 5 букв, например companycrm.')}</p><p>{tr('Platform: Desktop. Остальное оставьте как есть.')}</p></li>
      <li><h3>{tr('Нажмите Create application')}</h3><p>{tr('Сайт ответил ERROR и ничего не объяснил? Отключите VPN, подождите несколько минут или откройте страницу в другом браузере.')}</p></li>
      {!again && <li data-wrong={mixed || !!why('id') || !!why('hash') || !!save.error || undefined}><h3>{tr('Скопируйте сюда два значения')}</h3>{fields}</li>}
    </ol>
  );
  return (
    <form className="mail channel-parts" onSubmit={send}>
      {/* Ключи уже есть: человек пришёл их сверить, а не получать. Поля сразу под рукой, инструкция рядом. */}
      {again ? (
        <>
          <p>{b.app ? tr('Сейчас вписан App api_id {id}. Откройте сайт Телеграма и сравните: там же видно и App api_hash. Совпадает не всё? Впишите оба значения заново.', { id: b.app.id }) : tr('Откройте сайт Телеграма и впишите оба значения заново.')}</p>
          <p>{site}</p>
          {b.version !== null && b.numbers > 0 && <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{tr('Связь прервётся примерно на минуту. Подключённым аккаунтам, возможно, придётся войти заново.')}</span></p>}
          {fields}
          <details className="channel-how"><summary>{tr('Где взять ключи')}</summary>{steps}</details>
        </>
      ) : <><p>{tr('Телеграм просит, чтобы у каждой программы были свои ключи. Они бесплатные, получить их может владелец любого аккаунта. Нужны один раз, на все аккаунты компании, и займёт это минуты три.')}</p><p className="hint">{tr('Потом останется поставить программу моста и снять код телефоном.')}</p>{steps}</>}
      <div className="dialog-actions">
        {onBack && <button type="button" className="btn" onClick={onBack}>{tr('Не менять')}</button>}
        <button type="submit" className="btn primary" disabled={save.isPending || mixed}>{save.isPending ? tr('Сохраняем…') : again ? tr('Заменить ключи') : tr('Дальше')}</button>
      </div>
    </form>
  );
}

/** Строка о ключах на карточке программы. */
export function KeysLine({ b, busy }: { b: BridgeView; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const drop = useSend(() => api.del(`/bridges/${b.net}/app`), { refresh: PAGE, done: tr('Ключи стёрты') });
  if (b.app === undefined) return null;
  return (
    <div className="channel-keys">
      <dl className="mail-facts"><div><dt>{tr('Ключи Телеграма')}</dt><dd>{b.app ? <>App api_id {b.app.id}<small>{[b.app.by && tr('Кто вписал: {name}', { name: b.app.by }), dateText(b.app.at, { day: 'numeric', month: 'long', year: 'numeric' })].filter(Boolean).join(', ')}</small></> : tr('Ещё не вписаны')}</dd></div></dl>
      <div className="row wrap">
        <button type="button" className="btn small" disabled={busy || drop.isPending} onClick={() => setOpen(true)}>{b.app ? tr('Заменить ключи') : tr('Вписать ключи')}</button>
        {b.app && b.version === null && b.numbers === 0 && <ConfirmButton className="btn small" disabled={busy || drop.isPending} title={tr('Стереть ключи Телеграма?')} text={tr('Понадобятся снова: возьмите их на том же сайте, на my.telegram.org.')} confirm={tr('Стереть')} onConfirm={() => drop.mutate()}>{tr('Стереть ключи')}</ConfirmButton>}
      </div>
      <Dialog open={open} onOpenChange={setOpen} title={tr('Ключи Телеграма')}><KeysForm b={b} again={!!b.app} onDone={() => setOpen(false)} onBack={b.app ? () => setOpen(false) : undefined} /></Dialog>
    </div>
  );
}
