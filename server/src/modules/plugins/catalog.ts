// Каталог и файлы по адресу. Адреса каталога нет: система не спрашивает никого и ничего.
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { compareVersions, PLUGIN_MAX, say, type CatalogItem } from '@crm/shared/plugin';
import { AppError, bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { needUrl, safeFetch } from '../connections/net.ts';
import { loadRules } from './rules.ts';
import { PLUGIN_ID } from './schema.ts';
import { plugins } from './store.ts';

async function download(raw: string, max: number, what: string): Promise<string> {
  const url = needUrl(raw);
  let res: Response;
  let text: string;
  try {
    res = await safeFetch(url, { headers: { accept: 'application/json', 'user-agent': 'CRM-Modules/1' }, signal: AbortSignal.timeout(20_000) });
    // Репозитории отвечают перенаправлением на хранилище. Новый адрес проходит те же проверки.
    for (let i = 0; i < 3 && [301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location'); i++) res = await safeFetch(needUrl(new URL(res.headers.get('location')!, url).href), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    text = await res.text();
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw bad(tr('Не удалось скачать {what}: сервер {host} не ответил', { what, host: url.host }));
  }
  if (!res.ok) throw bad(tr('Не удалось скачать {what}: сервер {host} ответил {status}', { what, host: url.host, status: String(res.status) }));
  if (Buffer.byteLength(text) > max) throw new AppError(413, 'large', tr('Файл по этому адресу слишком большой'));
  return text;
}
export const downloadModule = (url: string): Promise<string> => download(url, PLUGIN_MAX, tr('файл модуля'));

const words = z.union([z.string().max(2000), z.object({ ru: z.string().max(2000).optional(), en: z.string().max(2000).optional() })]);
const item = z.object({ id: z.string().max(60).regex(PLUGIN_ID), name: words, about: words.default(''), version: z.string().max(30).regex(/^\d+\.\d+\.\d+/), author: z.string().max(100).default(''), icon: z.string().max(40).regex(/^[a-z0-9-]+$/).catch('package'), url: z.string().max(1000) });
/** { "modules": [{ id, name, about, version, author, icon, url }] }. url файла может быть относительным. */
export async function listCatalog(db: Db): Promise<CatalogItem[]> {
  const { catalog } = await loadRules(db);
  if (!catalog) return [];
  const text = await download(catalog, 4 * 1024 * 1024, tr('каталог'));
  let list: unknown;
  try {
    list = (JSON.parse(text) as { modules?: unknown }).modules;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) throw bad(tr('По адресу каталога лежит не каталог модулей: нужен JSON с перечнем modules'));
  const out: CatalogItem[] = [];
  for (const raw of list.slice(0, 2000)) {
    const r = item.safeParse(raw);
    // Одна неверная запись не закрывает остальной каталог.
    if (!r.success) continue;
    let url: string;
    try {
      url = needUrl(new URL(r.data.url, catalog).href).href;
    } catch {
      continue;
    }
    const live = plugins().find((p) => p.code === r.data.id && p.state !== 'removed');
    out.push({ id: r.data.id, name: say(r.data.name) || r.data.id, about: say(r.data.about), icon: r.data.icon, version: r.data.version, author: r.data.author, url, installed: live?.version ?? null, newer: !!live && compareVersions(r.data.version, live.version) > 0 });
  }
  return out;
}
