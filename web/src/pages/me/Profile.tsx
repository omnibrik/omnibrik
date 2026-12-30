// Профиль: фото, имя и поля карточки. Что видно и что можно менять, решил администратор, а проверяет сервер.
import { Camera, Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { Cabinet, ChangeView, Mode } from '@crm/shared/cabinet';
import type { Me } from '@crm/shared/directory';
import type { FieldDef, Json, RowData } from '@crm/shared/fields';
import { tr, type Lang } from '@crm/shared/i18n';
import { SKIN_IDS, SKINS, skinFor, type OwnLook, type SkinId } from '@crm/shared/skins';
import { api, ApiFail, queryClient, useSend } from '../../app/api';
import { useBrand } from '../../app/brand';
import { langOptions } from '../../app/lang';
import { useDirectory, useMe } from '../../app/session';
import { pickLight, useTheme } from '../../app/theme';
import { FieldsForm, FieldValue } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { Avatar, Dialog, Pill, Segmented, Select } from '../../ui/kit';
import { AccentPicker, SkinTiles } from '../../ui/skins';
import { say } from '../../ui/toast';
import { CABINET, dayShort } from './data';

/** Сторона квадрата, в который обрезается фото: самый крупный показ с запасом для чётких экранов. */
const SIDE = 320;
/** Уменьшает фото в браузере. Вместе с размером из файла уходит и место съёмки. */
async function shrink(file: File): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!image) throw new Error(tr('Не получилось открыть картинку. Подойдёт фото в PNG, JPG или WebP'));
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(SIDE, side);
  const c = canvas.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  // Прозрачное иначе стало бы чёрным.
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, canvas.width, canvas.width);
  image.close();
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error(tr('Не получилось подготовить фото')))), 'image/jpeg', 0.86));
}
interface Saved {
  saved: number;
  requestId: string | null;
}
const told = (r: Saved) => say(r.requestId ? tr('Отправлено на подтверждение в отдел кадров') : tr('Сохранено'));

export function Photo({ mode }: { mode: Mode | undefined }) {
  const me = useMe();
  const upload = useSend(async (file: File) => {
    const form = new FormData();
    form.append('file', await shrink(file), 'photo.jpg');
    return api.post<Saved>('/cabinet/photo', form);
  }, { refresh: CABINET, onDone: told });
  const remove = useSend(() => api.del<Saved>('/cabinet/photo'), { refresh: CABINET, onDone: told });
  const may = mode === 'edit' || mode === 'ask';
  if (!mode) return null;
  return (
    <div className="me-photo">
      <Avatar name={me.name} photo={me.photo} />
      {may && (
        <label className="me-photo-pick">
          <Camera size={16} aria-hidden="true" /><span className="sr">{me.photo ? tr('Заменить фото') : tr('Добавить фото')}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={upload.isPending} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
        </label>
      )}
      {may && me.photo && <button type="button" className="link" disabled={remove.isPending} onClick={() => remove.mutate()}>{tr('Убрать фото')}</button>}
    </div>
  );
}

function Shown({ field, c }: { field: FieldDef; c: Cabinet }) {
  const d = useDirectory();
  const value = c.values[field.id];
  if (field.id === '@roles') return <span className="pills">{(value as string[] | undefined)?.map((id) => <Pill key={id} color={d.role(id)?.color}>{d.role(id)?.name ?? '…'}</Pill>)}</span>;
  return <FieldValue field={field} value={value} labels={c.labels} data={c.values} />;
}

function EditDialog({ c, onClose }: { c: Cabinet; onClose: () => void }) {
  const may = c.fields.filter((x) => (x.mode === 'edit' || x.mode === 'ask') && x.field.id !== '@photo');
  const [values, setValues] = useState<RowData>(c.values);
  const changed = Object.fromEntries(may.filter((x) => JSON.stringify(values[x.field.id] ?? null) !== JSON.stringify(c.values[x.field.id] ?? null)).map((x) => [x.field.id, values[x.field.id] ?? null] as [string, Json]));
  const save = useSend(() => api.put<Saved>('/cabinet/fields', { data: changed }), { refresh: CABINET, onDone: (r) => { told(r); onClose(); } });
  const asks = may.some((x) => x.mode === 'ask' && x.field.id in changed);
  const all = may.every((x) => x.mode === 'ask');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Мои данные')} about={all ? tr('Изменения увидит отдел кадров. Они вступят в силу после его согласия.') : undefined}>
      <form className="me-edit" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <PickFrom value={{ url: '/cabinet/pick', data: changed }}><FieldsForm fields={may.map(({ field, mode }) => (mode === 'ask' && !all ? { ...field, hint: tr('Меняется с подтверждения отдела кадров') } : field))} values={values} labels={c.labels} onChange={setValues} errors={save.error?.fields} /></PickFrom>
        <div className="dialog-actions"><button className="btn primary" disabled={save.isPending || !Object.keys(changed).length}>{asks || all ? tr('Отправить на подтверждение') : tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

const CHANGE: Record<ChangeView['status'], string> = { waiting: 'gold', done: 'green', declined: 'red' };
function Changes({ list }: { list: ChangeView[] }) {
  if (!list.length) return null;
  const name = { waiting: tr('Ждёт подтверждения'), done: tr('Принято'), declined: tr('Отклонено') };
  return (
    <section className="me-part">
      <h2>{tr('Изменения на подтверждении')}</h2>
      <div className="panel">
        {list.map((x) => <Link key={x.id} href={`/requests/${x.requestId}`} className="plain-row"><span><b>{x.fields.join(', ')}</b><small>{dayShort(x.at.slice(0, 10))}</small></span><Pill color={CHANGE[x.status]}>{name[x.status]}</Pill></Link>)}
      </div>
    </section>
  );
}

function Language() {
  const me = useMe();
  const save = useSend((lang: Lang) => api.put('/me/lang', { lang }), { refresh: ['/me'] });
  // Пока готов один язык, выбирать не из чего.
  if (langOptions.length < 2) return null;
  return (
    <section className="me-part">
      <h2>{tr('Язык')}</h2>
      <div className="me-lang"><Select label={tr('Язык')} value={me.lang} options={langOptions} onChange={(lang) => save.mutate(lang)} /></div>
    </section>
  );
}

/** Своя тема, светлая или тёмная, свой цвет. Меняется сразу, без кнопки. */
function Look() {
  const me = useMe();
  const brand = useBrand();
  const { light } = useTheme();
  const box = useRef<HTMLElement>(null);
  // Сюда ведёт пункт «Оформление» из меню под именем.
  useEffect(() => { if (location.hash === '#look') box.current?.scrollIntoView(); }, []);
  const save = useSend(async (patch: Partial<OwnLook>) => {
    // Полей здесь нет, одни плитки: без списка полей отказ покажет всплывающее сообщение, его видно с любого места.
    await api.put('/me/look', patch).catch((e: ApiFail) => { throw new ApiFail(e.status, e.code, e.message); });
    // Ответ пустой, поэтому своё кладём на место сами: тема встаёт сразу, а не после повторного чтения.
    queryClient.setQueryData<Me>(['/me'], (m) => m && { ...m, look: { ...m.look, ...patch } });
  }, { refresh: ['/me'] });
  const own: OwnLook = { ...me.look, ...(save.isPending ? save.variables : {}) };
  const skins = SKIN_IDS.filter((id) => skinFor(brand.look, id) === id);
  return (
    <section className="me-part me-look" id="look" ref={box}>
      <h2>{tr('Оформление')}</h2>
      {skins.length > 1 && (
        <SkinTiles<SkinId | 'company'> label={tr('Своя тема')} value={own.skin ?? 'company'} onChange={(id) => save.mutate({ skin: id === 'company' ? null : id })}
          options={[{ value: 'company', skin: brand.look.skin, name: tr('Как у компании'), about: tr(SKINS[brand.look.skin].name) }, ...skins.map((id) => ({ value: id, skin: id }))]} />
      )}
      <div className="input-field">
        <span>{tr('Светлая или тёмная')}</span>
        <div><Segmented label={tr('Светлая или тёмная')} value={light ?? 'auto'} onChange={(v) => pickLight(v === 'auto' ? null : v)}
          options={[{ value: 'light', label: tr('Светлая⟨тема⟩') }, { value: 'dark', label: tr('Тёмная⟨тема⟩') }, { value: 'auto', label: tr('Как на устройстве') }]} /></div>
        <small className="hint">{tr('Запоминается только на этом устройстве')}</small>
      </div>
      <div className="input-field">
        <span>{tr('Цвет выделения')}</span>
        <AccentPicker value={own.color} none={brand.color ? tr('Как у компании') : tr('Как у темы')} onChange={(color) => save.mutate({ color })} />
      </div>
    </section>
  );
}

export function Profile({ c, lang, look }: { c: Cabinet; lang: boolean; look: boolean }) {
  const [editing, setEditing] = useState(false);
  const rows = c.fields.filter((x) => x.field.id !== '@photo');
  const may = rows.some((x) => x.mode === 'edit' || x.mode === 'ask');
  return (
    <>
      <div className="panel">
        <dl className="me-fields">
          {rows.map(({ field }) => <div key={field.id}><dt>{field.name}</dt><dd>{c.values[field.id] === undefined || c.values[field.id] === null ? <span className="hint">{tr('не указано')}</span> : <Shown field={field} c={c} />}</dd></div>)}
        </dl>
      </div>
      {may && <button type="button" className="btn me-change" onClick={() => setEditing(true)}><Pencil size={15} aria-hidden="true" /> {tr('Изменить данные')}</button>}
      {!c.card && <p className="hint me-under">{tr('Карточки сотрудника у вас пока нет, поэтому часть полей пуста. Её заводит отдел кадров.')}</p>}
      <Changes list={c.changes} />
      {lang && <Language />}
      {look && <Look />}
      {editing && <EditDialog c={c} onClose={() => setEditing(false)} />}
    </>
  );
}
