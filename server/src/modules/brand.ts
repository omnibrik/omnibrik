// Название, логотип и цвет системы: их видно ещё до входа.
import { createReadStream } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { habitsOf } from '@crm/shared/choices';
import { COLORS, type Brand } from '@crm/shared/directory';
import { isLang, LANGS, type Lang, trIn } from '@crm/shared/i18n';
import { PROJECT_SHORT } from '@crm/shared/project';
import { isSkin, SKIN_IDS, USUAL_LOOK, type CompanyLook } from '@crm/shared/skins';
import { read } from '../core/read.ts';
import { config } from '../config.ts';
import { need } from '../core/access.ts';
import { loadChoices, onChoice } from '../core/choices.ts';
import { bad, missing } from '../core/errors.ts';
import { audit, emit } from '../core/events.ts';
import { refreshLang } from '../core/lang.ts';
import { refreshMoney } from '../core/rates.ts';
import type { Db } from '../db.ts';
import { nameDefaults } from '../seed/names.ts';
import { drawIcon, readPng } from './brand-icon.ts';

interface Stored {
  name: string;
  color: string | null;
  logoId: string | null;
  logoDarkId: string | null;
  /** Своя картинка для значка на экране телефона. Без неё значок получается из логотипа. */
  iconId: string | null;
  lang: Lang;
  /** Тема компании. Незнакомую мог записать более новый выпуск, поэтому читают её через lookOf. */
  skin: string;
  /** Какие темы сотрудник может поставить себе. null: любую, и ту, что появится в следующих версиях. */
  skins: string[] | null;
}
const EMPTY: Stored = { name: PROJECT_SHORT, color: null, logoId: null, logoDarkId: null, iconId: null, lang: 'ru', skin: USUAL_LOOK.skin, skins: null };

export const loadStored = async (db: Db): Promise<Stored> => {
  const [s] = await db<{ value: Partial<Stored> }[]>`select value from settings where key = 'brand'`;
  return { ...EMPTY, ...s?.value };
};
/** Незнакомая тема компании читается как «Классика», из списка незнакомые выпадают. */
export const lookOf = ({ skin, skins }: Pick<Stored, 'skin' | 'skins'>): CompanyLook =>
  ({ skin: isSkin(skin) ? skin : USUAL_LOOK.skin, skins: SKIN_IDS.filter((x) => !Array.isArray(skins) || skins.includes(x)) });
/** Был ли файл логотипом: такую картинку уже видели все, и вернуть её может любой, кто ведёт настройку. */
export const wasLogo = async (db: Db, id: string): Promise<boolean> =>
  (await db`select 1 from config_history h, unnest(array[h.before, h.after]) d where ${id} in (d -> 'brand' ->> 'logo', d -> 'brand' ->> 'logoDark', d -> 'brand' ->> 'icon') limit 1`).length > 0;
const url = (id: string | null, dark: boolean) => (id ? `/api/brand/logo?${dark ? 'dark=1&' : ''}v=${id.slice(-8)}` : null);
/** Адрес значка меняется вместе с картинкой и цветом: телефон хранит его долго. */
const iconUrl = (b: Stored, size: number, safe = false) => `/api/brand/icon/${size}?${safe ? 'safe=1&' : ''}v=${(b.iconId ?? b.logoId)?.slice(-8) ?? b.color ?? 'crm'}`;
export const loadBrand = async (db: Db): Promise<Brand> => {
  const b = await loadStored(db);
  const choices = await loadChoices(db);
  const look = lookOf(b);
  return {
    name: b.name, color: b.color, logo: url(b.logoId, false), logoDark: url(b.logoDarkId ?? b.logoId, !!b.logoDarkId), icon: iconUrl(b, 180), ownIcon: !!b.iconId, lang: isLang(b.lang) ? b.lang : 'ru', habits: habitsOf(choices),
    look, clientSkin: choices.clientSkin ? look.skin : USUAL_LOOK.skin,
  };
};
// Ответ на это правило приходит на экран вместе с темой компании.
onChoice('clientSkin', (tx) => emit(tx, 'push', { userIds: 'all', topic: 'brand' }));
/** Готовые значки. Рисовать их каждому телефону заново незачем: размеров всего несколько. */
const icons = new Map<string, Promise<Buffer>>();

/** Тип картинки по её началу: расширению и заголовку запроса доверять нельзя. SVG не принимаем: внутри может быть код. */
async function imageType(path: string): Promise<string | null> {
  const file = await open(path, 'r');
  try {
    const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0);
    if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
    return buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
  } finally {
    await file.close();
  }
}

export default async function brand(app: FastifyInstance) {
  const { sql } = app;
  const fullPath = (path: string) => resolve(config.dataDir, 'files', path);

  app.get('/brand', { config: { public: true } }, () => loadBrand(sql));

  app.get('/brand/logo', { config: { public: true } }, async (req, reply) => {
    const b = await loadStored(sql);
    const id = read(z.object({ dark: z.string().optional() }), req.query).dark ? b.logoDarkId : b.logoId;
    const [f] = id ? await sql<{ path: string }[]>`select path from files where id = ${id}` : [];
    const type = f && (await imageType(fullPath(f.path)).catch(() => null));
    if (!f || !type) throw missing('Логотипа нет');
    // Адрес меняется вместе с картинкой, поэтому хранить её в браузере можно долго.
    return reply
      .headers({ 'content-type': type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cache-control': 'public, max-age=31536000, immutable' })
      .send(createReadStream(fullPath(f.path)));
  });

  /** По этому описанию телефон ставит CRM на главный экран: со своим названием, значком и на весь экран. */
  app.get('/brand/manifest', { config: { public: true } }, async (req, reply) => {
    const b = await loadStored(sql);
    // У кабинета клиента своя дверь: значок клиента не должен вести на вход сотрудников.
    const portal = read(z.object({ for: z.string().optional() }), req.query).for === 'portal';
    const home = portal ? '/portal' : '/';
    const lang = isLang(b.lang) ? b.lang : 'ru';
    return reply.headers({ 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-cache' }).send(JSON.stringify({
      id: home, name: b.name, short_name: b.name, lang, dir: 'ltr', start_url: home, scope: home, display: 'standalone', background_color: '#f1f2ef', theme_color: '#ffffff', categories: ['business', 'productivity'],
      icons: [192, 512].flatMap((size) => [false, true].map((safe) => ({ src: iconUrl(b, size, safe), sizes: `${size}x${size}`, type: 'image/png', purpose: safe ? 'maskable' : 'any' }))),
      ...(portal ? {} : { shortcuts: [{ name: trIn(lang, 'Мои задачи'), url: '/tasks' }] }),
    }));
  });
  app.get('/brand/icon/:size', { config: { public: true } }, async (req, reply) => {
    const size = Number(read(z.object({ size: z.enum(['180', '192', '512'], 'Такого размера нет') }), req.params).size);
    const safe = !!read(z.object({ safe: z.string().optional() }), req.query).safe;
    const b = await loadStored(sql);
    const id = b.iconId ?? b.logoId;
    const key = [id, b.color, size, safe].join(':');
    if (icons.size > 40) icons.clear();
    const icon = icons.get(key) ?? (async () => {
      const [f] = id ? await sql<{ path: string }[]>`select path from files where id = ${id}` : [];
      const picture = f ? await readFile(fullPath(f.path)).then(readPng, () => null) : null;
      return drawIcon(size, { picture, own: !!b.iconId, color: b.color, safe });
    })();
    icons.set(key, icon);
    // База ответила ошибкой: в следующий раз рисуем заново, а не отдаём ту же ошибку до перезапуска.
    icon.catch(() => icons.delete(key));
    return reply.headers({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=31536000, immutable' }).send(await icon);
  });

  app.put('/brand', async (req) => {
    const u = need(req, 'settings');
    const logo = z.string().uuid().nullable().optional();
    const b = read(z.object({
      name: z.string().trim().min(1, 'Напишите название').max(40, 'Не длиннее 40 символов').optional(), color: z.enum(COLORS).nullable().optional(), logoId: logo, logoDarkId: logo, iconId: logo, lang: z.enum(Object.keys(LANGS) as [Lang, ...Lang[]]).optional(),
      skin: z.enum(SKIN_IDS).optional(), skins: z.array(z.enum(SKIN_IDS)).max(100).optional(),
    }), req.body);
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(715003)`;
      const before = await loadStored(tx);
      for (const key of ['logoId', 'logoDarkId', 'iconId'] as const) {
        const id = b[key];
        if (!id || id === before.logoId || id === before.logoDarkId || id === before.iconId) continue;
        // Только свой файл или прежний логотип: иначе логотипом можно было бы открыть всем чужой документ.
        const [f] = await tx<{ path: string; size: number }[]>`update files set used_at = now() where id = ${id} and (created_by = ${u.id} or ${await wasLogo(tx, id)}) returning path, size`;
        if (!f) throw bad('Загрузите картинку заново', { [key]: 'Файл не найден' });
        if (f.size > 1024 * 1024) throw bad('Картинка больше 1 МБ', { [key]: 'Не больше 1 МБ' });
        const type = await imageType(fullPath(f.path)).catch(() => null);
        if (key === 'iconId' && type !== 'image/png') throw bad('Для значка подойдёт картинка PNG', { [key]: 'Нужен файл PNG' });
        if (!type) throw bad('Подойдёт картинка PNG, JPG или WebP', { [key]: 'Неподходящий файл' });
      }
      const after = { ...before, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
      // Разрешили все: храним это, а не список, чтобы тема из следующей версии тоже открылась.
      if (b.skins) after.skins = SKIN_IDS.every((x) => b.skins!.includes(x)) ? null : SKIN_IDS.filter((x) => b.skins!.includes(x));
      await tx`insert into settings (key, value) values ('brand', ${tx.json(after as never)}) on conflict (key) do update set value = excluded.value`;
      // В мастере первого запуска язык выбирают уже после того, как система назвала первую роль и компанию.
      const [first] = await tx`select 1 from settings where key = 'setup' and value ->> 'fresh' = 'true'`;
      if (first && after.lang !== before.lang) await nameDefaults(tx, after.lang);
      await audit(tx, { userId: u.id, action: 'change', entity: 'brand', title: after.name, data: { before, after } });
      await emit(tx, 'push', { userIds: 'all', topic: 'brand' });
    });
    await refreshLang(sql);
    // Вместе с языком могли смениться названия наборов курсов.
    if (b.lang) await refreshMoney(sql);
    return loadBrand(sql);
  });
}
