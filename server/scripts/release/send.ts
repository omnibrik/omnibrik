// Отправляет собранный выпуск на GitHub: npm run release -- 1.3.0 --send
// Кладёт в черновик файл выпуска, versions.json, гайд и справку в PDF и ставит метку. Дальше работает GitHub (.github/workflows/release.yml): ещё раз прогоняет проверки, сверяет подпись и сам открывает выпуск.
// Пока выпуск черновик, CRM о нём не знает, поэтому отправить можно и повторно.
import { spawnSync } from 'node:child_process';
import { existsSync, openAsBlob, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NEWS_FILES } from '@crm/shared/upgrade/system';
import { FEED, fileOf, needReady } from './signed.ts';

/** Подменяется только в проверках. */
export const hub = { web: 'https://github.com', api: 'https://api.github.com', uploads: 'https://uploads.github.com' };

export interface SendOptions {
  /** Папка проекта. */
  root: string;
  /** Где лежит готовое. */
  dir: string;
  /** «владелец/хранилище». */
  repo: string;
  token: () => string;
  keys?: string[];
  say?: (text: string) => void;
}
interface Asset { id: number; name: string; size: number; state: string; digest?: string | null }
interface Draft { id: number; draft: boolean; tag_name: string; html_url: string; assets: Asset[] }

/** Вход в GitHub тот же, что у git push. На экран он не выводится. */
export function gitToken(root: string): string {
  const given = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (given) return given;
  const r = spawnSync('git', ['credential', 'fill'], { cwd: root, input: `protocol=https\nhost=${new URL(hub.web).host}\n\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const token = /^password=(.+)$/m.exec(r.stdout ?? '')?.[1];
  if (!token) throw new Error('Войти в GitHub не вышло. Войдите через git (git push откроет окно входа) или задайте GITHUB_TOKEN');
  return token;
}

/** Гайд и справка в PDF. Их собирают npm run guide и npm run guide:docs. */
const BOOKS = ['guide-en.pdf', 'docs-en.pdf', 'guide-ru.pdf', 'docs-ru.pdf'];
/** Название из файла PDF, в нём стоит номер версии. Латиницу браузер пишет в скобках, остальное шестнадцатеричным кодом. */
export function titleOf(pdf: Buffer): string {
  const m = /\/Title\s*(?:\(([^)]*)\)|<((?:[0-9A-Fa-f]{4})+)>)/.exec(pdf.toString('latin1'));
  return m?.[2] ? Buffer.from(m[2], 'hex').swap16().toString('utf16le') : (m?.[1] ?? '');
}

/** Что показать на странице выпуска: список изменений и какой файл для чего. Архивы «Source code» GitHub добавляет сам, и их легко принять за выпуск. */
export function notesOf(root: string, version: string, books: string[] = []): string {
  const cut = (file: string) => {
    const text = readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');
    const from = text.indexOf(`\n## ${version}`);
    if (from < 0) throw new Error(`В ${file} нет версии ${version}`);
    const to = text.indexOf('\n## ', from + 4);
    return text.slice(text.indexOf('\n', from + 1), to < 0 ? undefined : to).trim();
  };
  const book = (name: string, says: string) => (books.includes(name) ? ` ${says} \`${name}\`.` : '');
  return [
    cut(NEWS_FILES.en),
    `### How to update\n\nIn the CRM: **Settings**, **Updates and backups**, **Update**. If the server has no internet access, download \`${fileOf(version)}\` below and upload it on the same page. \`${FEED}\` is the list the CRM reads by itself, and “Source code” is for developers.${book('guide-en.pdf', 'The picture guide is')}${book('docs-en.pdf', 'The documentation is')}`,
    `<details><summary>По-русски</summary>\n\n${cut(NEWS_FILES.ru)}\n\n### Как обновить\n\nВ CRM: **Настройки**, **Обновления и копии**, **Обновить**. Если сервер не выходит в интернет, скачайте ниже \`${fileOf(version)}\` и загрузите его на той же странице. \`${FEED}\` читает сама CRM, а «Source code» нужен разработчикам.${book('guide-ru.pdf', 'Гайд со снимками:')}${book('docs-ru.pdf', 'Справка:')}\n\n</details>`,
  ].join('\n\n');
}

export async function send(version: string, o: SendOptions): Promise<{ page: string }> {
  const say = o.say ?? ((text) => console.log(`— ${text}`));
  const tag = `v${version}`;
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: o.root, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${(r.stderr || r.stdout || String(r.error ?? '')).trim()}`);
    return r.stdout.trim();
  };
  await needReady(o.dir, version, o.root, o.keys);
  if (git('status', '--porcelain')) throw new Error('В проекте есть незаписанные изменения. Сделайте коммит и повторите');
  if (git('branch', '--show-current') !== 'main') throw new Error('Выпуск отправляют с ветки main');
  const books = BOOKS.filter((x) => existsSync(resolve(o.root, x)));
  const old = books.filter((x) => !titleOf(readFileSync(resolve(o.root, x))).endsWith(`, ${version}`));
  if (old.length) throw new Error(`Собраны не для версии ${version}: ${old.join(', ')}. Соберите их заново: npm run guide и npm run guide:docs, для каждого языка`);
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: o.root, encoding: 'utf8', windowsHide: true }).stdout?.trim();
  if (!origin) throw new Error(`Хранилище не подключено: git remote add origin ${hub.web}/${o.repo}.git`);
  if (origin.replace(/\.git$/, '').toLowerCase() !== `${hub.web}/${o.repo}`.toLowerCase()) throw new Error(`Проект подключён к ${origin}, а его адрес ${hub.web}/${o.repo}`);

  const token = o.token();
  const ask = async <T>(method: string, url: string, body?: object | Blob): Promise<T> => {
    const file = body instanceof Blob;
    const r = await fetch(url, {
      method, signal: AbortSignal.timeout(file ? 30 * 60_000 : 60_000), body: file ? body : body && JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'crm-release', ...(body ? { 'content-type': file ? 'application/octet-stream' : 'application/json' } : {}) },
    });
    const answer = await r.json().catch(() => null) as { message?: string } | null;
    if (r.ok) return answer as T;
    if (r.status === 404) throw new Error(`GitHub не показывает ${o.repo}: хранилища ещё нет, или у этого входа нет к нему доступа`);
    if (r.status === 401 || r.status === 403) throw new Error(`GitHub не разрешил: ${answer?.message ?? r.status}`);
    throw new Error(`GitHub ответил ${r.status}: ${answer?.message ?? ''}`);
  };
  const at = `${hub.api}/repos/${o.repo}/releases`;
  // Черновика нет среди выпусков, которые ищут по метке, поэтому смотрим весь список.
  const past = (await ask<Draft[]>('GET', `${at}?per_page=100`)).find((r) => r.tag_name === tag);
  if (past && !past.draft) throw new Error(`Версия ${version} уже вышла: ${past.html_url}. Людям она уже могла прийти, поэтому исправление выпускают под новым номером`);

  say('Код');
  git('push', 'origin', 'main');
  const text = { tag_name: tag, target_commitish: 'main', name: version, body: notesOf(o.root, version, books), draft: true };
  const draft = past ? await ask<Draft>('PATCH', `${at}/${past.id}`, text) : await ask<Draft>('POST', at, text);
  for (const [dir, name] of [[o.dir, fileOf(version)], [o.dir, FEED], ...books.map((x) => [o.root, x])]) {
    say(name);
    const body = await openAsBlob(resolve(dir, name));
    for (const a of draft.assets.filter((x) => x.name === name)) await ask('DELETE', `${at}/assets/${a.id}`);
    const up = await ask<Asset>('POST', `${hub.uploads}/repos/${o.repo}/releases/${draft.id}/assets?name=${encodeURIComponent(name)}`, body);
    if (up.state !== 'uploaded' || up.size !== body.size) throw new Error(`${name} дошёл до GitHub не целиком. Повторите команду`);
  }
  if (books.length < BOOKS.length) say(`Без PDF: ${BOOKS.filter((x) => !books.includes(x)).join(', ')}. Их собирают npm run guide и npm run guide:docs`);
  say(`Метка ${tag}`);
  // Выпуск ещё никто не видел, поэтому метку от прошлой попытки можно переставить.
  git('tag', '--force', tag);
  git('push', '--force', 'origin', `refs/tags/${tag}`);
  return { page: `${hub.web}/${o.repo}/actions` };
}
