// Откуда берутся новые версии: выпуски проекта на GitHub, своё хранилище там же или свой адрес. Вместе с вопросом не уходит ничего: ни версия, ни название компании.
import { z } from 'zod';
import { tr } from '@crm/shared/i18n';
import { PROJECT_REPO } from '@crm/shared/project';
import { BRIDGES_FILE, BRIDGES_TAG } from '@crm/shared/upgrade/bridges';
import { AppError, bad } from '../../core/errors.ts';
import { openSecret, readable, sealSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { needUrl, safeFetch } from '../connections/net.ts';

/** Вместо адреса: выпуски самого проекта. Так у всех, кто не выбрал другого. */
export const GITHUB = 'github';
/** Подменяется только в проверках. repo: null, когда у проекта своего хранилища нет. */
export const hub: { web: string; api: string; repo: string | null } = { web: 'https://github.com', api: 'https://api.github.com', repo: PROJECT_REPO };
const FEED = 'versions.json';

export interface Place {
  /** Адрес списка выпусков. */
  feed: string;
  /** «владелец/хранилище», если это GitHub. */
  repo: string | null;
}
/** Адрес может вести на страницу хранилища: список выпусков в нём лежит всегда в одном месте. */
export function placeOf(source: string): Place | null {
  const onHub = (repo: string): Place => ({ repo, feed: `${hub.web}/${repo}/releases/latest/download/${FEED}` });
  if (!source) return null;
  if (source === GITHUB) return hub.repo ? onHub(hub.repo) : null;
  const m = source.startsWith(`${hub.web}/`) && /^([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/releases(?:\/latest(?:\/download\/versions\.json)?)?)?\/?$/.exec(source.slice(hub.web.length + 1));
  return m ? onHub(m[1]) : { feed: source, repo: null };
}
/** Прямая ссылка на файл выпуска. Под словом latest на GitHub лежит только последний, поэтому версия названа в адресе. */
export const fileUrl = (p: Place, r: { version: string; file: string }): string => (p.repo ? `${hub.web}/${p.repo}/releases/download/v${r.version}/${r.file.split('/').at(-1)}` : new URL(r.file, p.feed).href);
/** Страница выпуска для человека. */
export const pageUrl = (p: Place, version: string): string | null => (p.repo ? `${hub.web}/${p.repo}/releases/tag/v${version}` : null);

export const loadSource = async (db: Db): Promise<string> => {
  const [s] = await db<{ value: { source?: string } }[]>`select value from settings where key = 'system'`;
  return s?.value.source ?? (hub.repo ? GITHUB : '');
};
// Ключ доступа лежит отдельно от остального: его не видно ни в журнале, ни в файле настройки, ни на странице.
export const loadToken = async (db: Db): Promise<string | null> => {
  const [s] = await db<{ value: { sealed: string } }[]>`select value from settings where key = 'system_token'`;
  const sealed = s && Buffer.from(s.value.sealed, 'base64');
  return sealed && readable(sealed) ? openSecret(sealed) : null;
};
export async function saveToken(db: Db, token: string | null): Promise<void> {
  if (token) await db`insert into settings (key, value) values ('system_token', ${db.json({ sealed: sealSecret(token).toString('base64') })}) on conflict (key) do update set value = excluded.value`;
  else await db`delete from settings where key = 'system_token'`;
}

/** Идёт по перенаправлениям. Ключ доступа получает только тот сервер, у которого спрашивали: файл GitHub отдаёт с чужого адреса. */
async function follow(raw: string, o: { max?: number; headers?: Record<string, string>; token?: string | null } = {}): Promise<Response> {
  let url = needUrl(raw);
  const { origin } = url;
  for (let i = 0; i < 6; i++) {
    const res = await safeFetch(url, { headers: { accept: '*/*', 'user-agent': 'CRM', ...o.headers, ...(o.token && url.origin === origin ? { authorization: `Bearer ${o.token}` } : {}) }, signal: AbortSignal.timeout(o.max ? 9 * 60_000 : 20_000) }, o.max);
    const next = res.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(res.status) || !next) return res;
    url = needUrl(new URL(next, url).href);
  }
  throw bad('Адрес выпусков перенаправляет по кругу');
}
const denied = (message: string) => new AppError(400, 'denied', message);
/** Почему ответа нет. У закрытого хранилища GitHub отвечает «не найдено»: о том, что оно есть, он посторонним не говорит. */
function refused(status: number, p: Place, token: string | null): AppError {
  const repo = p.repo ?? '';
  if (p.repo && token && (status === 401 || status === 403)) return denied(tr('GitHub не принял ключ доступа к хранилищу {repo}: у него вышел срок или нет права читать содержимое', { repo }));
  if (p.repo && status === 404) return denied(token ? tr('Ключ доступа не видит хранилища {repo}, или выпусков в нём ещё нет', { repo }) : tr('В хранилище {repo} на GitHub выпусков пока нет, или оно закрыто: тогда нужен ключ доступа', { repo }));
  return bad(tr('Адрес выпусков ответил ошибкой {status}', { status: String(status) }));
}

const assets = z.object({ assets: z.array(z.object({ name: z.string(), url: z.string() })) });
/** Файл выпуска из закрытого хранилища: по обычной ссылке его не отдают, только через API и с ключом. */
async function fromHub(p: Place, token: string, where: string, name: string, max?: number): Promise<Response> {
  const res = await follow(`${hub.api}/repos/${p.repo}/releases/${where}`, { token, headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
  if (!res.ok) throw refused(res.status, p, token);
  const found = assets.safeParse(await res.json().catch(() => null)).data?.assets.find((a) => a.name === name);
  if (!found) throw bad(tr('В выпуске на GitHub нет файла {name}', { name }));
  // Адрес прислал сервер, а ключ доступа уходит вместе с запросом: другому адресу он не достанется.
  if (new URL(found.url).origin !== new URL(hub.api).origin) throw bad(tr('В выпуске на GitHub нет файла {name}', { name }));
  return follow(found.url, { token, max, headers: { accept: 'application/octet-stream' } });
}
/** С ключом, если он вписан. Ключ не приняли? Хранилище могли уже открыть, поэтому спрашиваем и без него: просроченный ключ обновлениям не мешает. */
async function either(p: Place, token: string | null, withKey: (token: string) => Promise<Response>, plain: () => Promise<Response>): Promise<Response> {
  const need = (res: Response, key: string | null) => {
    if (!res.ok) throw refused(res.status, p, key);
    return res;
  };
  if (!p.repo || !token) return need(await plain(), null);
  try {
    return need(await withKey(token), token);
  } catch (e) {
    const open = e instanceof AppError && e.code === 'denied' ? await plain().catch(() => null) : null;
    if (open?.ok) return open;
    throw e;
  }
}
/** Список выпусков. */
export const askFeed = async (p: Place, token: string | null): Promise<string> =>
  (await either(p, token, (key) => fromHub(p, key, 'latest', FEED), () => follow(p.feed))).text();
/** Сам файл выпуска. */
export const askFile = (p: Place, token: string | null, r: { version: string; file: string }, max: number): Promise<Response> =>
  either(p, token, (key) => fromHub(p, key, `tags/v${r.version}`, r.file.split('/').at(-1)!, max), () => follow(fileUrl(p, r), { max }));

// ——— Мосты ———

/** Подписанный список проверенных мостов. На GitHub он лежит отдельным выпуском, последним тот не помечен. Своё место выпусков: файл рядом с versions.json. */
export const askBridges = async (p: Place, token: string | null): Promise<string> =>
  (await either(p, token, (key) => fromHub(p, key, `tags/${BRIDGES_TAG}`, BRIDGES_FILE), () => follow(p.repo ? `${hub.web}/${p.repo}/releases/download/${BRIDGES_TAG}/${BRIDGES_FILE}` : new URL(BRIDGES_FILE, p.feed).href))).text();
/** Сама программа со страницы её авторов: адрес взят из подписанного списка. Ключ доступа к нашему хранилищу авторам не уходит. */
export const askProgram = (url: string, max: number): Promise<Response> => follow(url.replace(/^https:\/\/github\.com(?=\/)/, hub.web), { max });
