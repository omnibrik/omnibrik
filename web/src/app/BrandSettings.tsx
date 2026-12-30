// Готовый блок для «Настроек» и первой настройки: название, логотип и язык. Тема и цвет живут на странице «Оформление».
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import type { Brand } from '@crm/shared/directory';
import { tr, type Lang } from '@crm/shared/i18n';
import { CompanyColor, CompanySkin } from '../pages/settings/Look';
import { Select } from '../ui/kit';
import { say } from '../ui/toast';
import { api, useSend } from './api';
import { BrandMark, useBrand } from './brand';
import { langOptions } from './lang';

/** В PDF и в письма WebP не вставить, поэтому такой логотип храним в PNG. Не вышло или стал больше 1 МБ: остаётся как был. */
async function asPng(file: File): Promise<File> {
  if (file.type !== 'image/webp') return file;
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return file;
  const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
  canvas.getContext('2d')?.drawImage(image, 0, 0);
  const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  return png && png.size <= 1024 * 1024 ? new File([png], file.name.replace(/\.webp$/i, '.png'), { type: 'image/png' }) : file;
}

/** Значок хранится квадратом 512 на 512: столько нужно самому большому экрану. */
async function asIcon(file: File): Promise<File> {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error(tr('Подойдёт картинка PNG, JPG или WebP'));
  const canvas = Object.assign(document.createElement('canvas'), { width: 512, height: 512 });
  const scale = Math.max(512 / image.width, 512 / image.height);
  canvas.getContext('2d')?.drawImage(image, (512 - image.width * scale) / 2, (512 - image.height * scale) / 2, image.width * scale, image.height * scale);
  const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  return new File([png!], 'icon.png', { type: 'image/png' });
}

/** first: первая настройка. Уводить из неё на другую страницу нельзя, поэтому тему и цвет выбирают тут же. */
export function BrandSettings({ first }: { first?: boolean }) {
  const brand = useBrand();
  const [name, setName] = useState(brand.name);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(brand.name), [brand.name]);
  const save = useSend((patch: { name?: string; logoId?: string | null; logoDarkId?: string | null; iconId?: string | null; lang?: Lang }) => api.put<Brand>('/brand', patch), { refresh: ['/brand'], done: tr('Сохранено') });

  const upload = async (key: 'logoId' | 'logoDarkId' | 'iconId', file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', key === 'iconId' ? await asIcon(file) : await asPng(file));
      const { id } = await api.post<{ id: string }>('/files', form);
      await save.mutateAsync({ [key]: id });
    } catch (e) {
      say((e as Error).message);
    }
    setBusy(false);
  };
  const picker = (key: 'logoId' | 'logoDarkId' | 'iconId', label: string) => (
    <label className="btn">
      {label}
      <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(e) => { void upload(key, e.target.files?.[0]); e.target.value = ''; }} />
    </label>
  );

  return (
    <section className="form" aria-label={tr('Название и логотип')}>
      <div className="brand-preview"><BrandMark big /></div>
      <label className="input-field">
        <span>{tr('Название системы')}</span>
        <input className="input" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== brand.name && save.mutate({ name })} />
        <small className="hint">{tr('Видно на экране входа, в меню и во вкладке браузера')}</small>
      </label>
      {langOptions.length > 1 && (
        <div className="input-field">
          <span>{tr('Язык компании')}</span>
          <Select label={tr('Язык компании')} value={brand.lang} options={langOptions} onChange={(lang) => save.mutate({ lang })} />
          <small className="hint">{tr('На нём видят систему те, кто не выбрал свой')}</small>
        </div>
      )}
      <div className="input-field">
        <span>{tr('Логотип')}</span>
        <div className="row wrap">
          {picker('logoId', brand.logo ? tr('Заменить') : tr('Загрузить'))}
          {brand.logo && picker('logoDarkId', tr('Для тёмной темы'))}
          {brand.logo && <button type="button" className="btn" onClick={() => save.mutate({ logoId: null, logoDarkId: null })}>{tr('Убрать')}</button>}
        </div>
        <small className="hint">{tr('PNG, JPG или WebP до 1 МБ, лучше с прозрачным фоном')}</small>
      </div>
      <div className="input-field">
        <span>{tr('Значок на экране телефона')}</span>
        <div className="row wrap">
          <img className="brand-icon" src={brand.icon} alt={tr('Так CRM будет выглядеть среди приложений')} width={52} height={52} />
          {picker('iconId', brand.ownIcon ? tr('Заменить') : tr('Поставить свою картинку'))}
          {brand.ownIcon && <button type="button" className="btn" onClick={() => save.mutate({ iconId: null })}>{tr('Вернуть обычный')}</button>}
        </div>
        <small className="hint">{brand.logo && !brand.ownIcon ? tr('Сделан из логотипа. Если логотип широкий, лучше поставить квадратную картинку: её края телефон скруглит') : tr('Квадратная картинка без надписей по краям: телефон их скруглит')}</small>
      </div>
      {first ? (
        <>
          <div className="input-field"><span>{tr('Тема компании')}</span><CompanySkin /></div>
          <div className="input-field"><span>{tr('Цвет выделения')}</span><CompanyColor /></div>
        </>
      ) : <p><Link href="/settings/look" className="link">{tr('Тема и цвет: Оформление')}</Link></p>}
    </section>
  );
}
