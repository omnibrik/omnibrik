// Вход через сервис (OAuth). Токены и всё, что к ним относится, лежат зашифрованными одной записью.
import { auth, type AuthProvider, type OAuthClientMetadata, type OAuthClientProvider, type OAuthDiscoveryState, type StoredOAuthClientInformation, type StoredOAuthTokens } from '@modelcontextprotocol/client';
import { tr } from '@crm/shared/i18n';
import { PROJECT } from '@crm/shared/project';
import { config } from '../../config.ts';
import { inTurn } from '../../core/bus.ts';
import { AppError, bad } from '../../core/errors.ts';
import { newToken, openSecret, sealSecret, tokenHash } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { needUrl, openNet } from './net.ts';
import { loadConnection, saveLogin, type Connection } from './store.ts';

export interface Login {
  client?: StoredOAuthClientInformation;
  tokens?: StoredOAuthTokens;
  found?: OAuthDiscoveryState;
}

const LOGIN_MINUTES = 10;
export const backUrl = () => `${config.publicUrl}/settings/connections/back`;
/** Описание CRM для сервисов, которые узнают программу по её адресу. Такой адрес бывает только открытым и по https. */
export const cardUrl = () => (config.publicUrl.startsWith('https://') ? `${config.publicUrl}/api/connections/client.json` : undefined);
export const clientCard = (): OAuthClientMetadata => ({
  client_name: PROJECT, redirect_uris: [backUrl()], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
  ...(config.publicUrl.startsWith('https://') ? { client_uri: config.publicUrl } : {}),
});

const needLogin = (c: Connection) => new AppError(400, 'login', tr('В сервис «{name}» нужно войти: «Настройки», «Сервисы»', { name: c.name }));

/**
 * Память библиотеки входа. save: каждое изменение сразу сохраняется, иначе одноразовый ключ обновления потерялся бы вместе с сервером.
 * Начатый вход живёт отдельно: если его бросить, прежний доступ продолжит работать.
 */
function provider(c: Connection, o: { save?: Sql; state?: string; verifier?: string; go?: (url: URL, verifier: string) => Promise<void> }): OAuthClientProvider {
  let verifier = o.verifier ?? '';
  const keep = async (part: Partial<Login>) => {
    c.login = { ...c.login, ...part };
    if (o.save) await saveLogin(o.save, c.id, c.login);
  };
  return {
    redirectUrl: backUrl(),
    clientMetadataUrl: cardUrl(),
    clientMetadata: clientCard(),
    sdkLogger: {},
    ...(o.state ? { state: () => o.state! } : {}),
    // Программу, которую завёл администратор, сервис знает и без регистрации.
    clientInformation: (ctx) => (c.clientId ? { client_id: c.clientId, ...(c.clientSecret ? { client_secret: c.clientSecret } : {}), ...(ctx ? { issuer: ctx.issuer } : {}) } : c.login.client),
    saveClientInformation: (client) => (c.clientId ? undefined : keep({ client })),
    tokens: () => c.login.tokens,
    saveTokens: (tokens) => keep({ tokens }),
    saveCodeVerifier: (x) => void (verifier = x),
    codeVerifier: () => verifier,
    saveDiscoveryState: (found) => keep({ found }),
    discoveryState: () => c.login.found,
    async redirectToAuthorization(url) {
      if (!o.go) throw needLogin(c);
      await o.go(url, verifier);
    },
  };
}

/** Начинает вход: возвращает адрес, который открывает администратор. */
export async function startLogin(sql: Sql, id: string, userId: string): Promise<string> {
  const c = await loadConnection(sql, id);
  if (c.auth !== 'oauth') throw bad('Этот сервис работает по ключу или без входа');
  // Сервис мог переехать или забыть программу: каждый вход начинается с чистого листа.
  c.login = {};
  const state = newToken();
  let target = '';
  const net = openNet();
  try {
    await auth(provider(c, {
      state,
      async go(url, verifier) {
        target = needUrl(url.href).href;
        await sql`delete from connection_logins where until < now() or (connection_id = ${id} and user_id = ${userId})`;
        await sql`insert into connection_logins (state, connection_id, user_id, verifier, until) values (${tokenHash(state)}, ${id}, ${userId}, ${sealSecret(JSON.stringify({ verifier, login: c.login }))}, now() + ${`${LOGIN_MINUTES} minutes`}::interval)`;
      },
    }), { serverUrl: c.url, fetchFn: net.fetch, forceReauthorization: true });
  } catch (e) {
    throw net.problem() ?? (e instanceof AppError ? e : bad(tr('Сервис «{name}» не дал начать вход. Возможно, программу в нём нужно зарегистрировать заранее: впишите её номер в настройки подключения', { name: c.name })));
  }
  if (!target) throw bad('Сервис не прислал адрес для входа');
  return target;
}

/** Сервис вернул человека обратно. Код принимается один раз и только от того, кто начал вход. */
export async function finishLogin(sql: Sql, userId: string, back: { state: string; code?: string; iss?: string; error?: string }): Promise<Connection> {
  const [l] = await sql<{ connection_id: string; verifier: Buffer }[]>`delete from connection_logins where state = ${tokenHash(back.state)} and user_id = ${userId} and until > now() returning connection_id, verifier`;
  if (!l) throw bad('Этот вход уже закончен или устарел. Начните его ещё раз');
  const c = await loadConnection(sql, l.connection_id);
  if (back.error || !back.code) throw bad(tr('Сервис «{name}» не разрешил вход', { name: c.name }));
  const begun = JSON.parse(openSecret(l.verifier)) as { verifier: string; login: Login };
  c.login = begun.login;
  const net = openNet();
  try {
    await auth(provider(c, { verifier: begun.verifier }), { serverUrl: c.url, authorizationCode: back.code, iss: back.iss, fetchFn: net.fetch });
    await saveLogin(sql, c.id, c.login);
  } catch (e) {
    throw net.problem() ?? (e instanceof AppError ? e : bad(tr('Сервис «{name}» не принял вход. Начните его ещё раз', { name: c.name })));
  }
  return c;
}

const locks = new Map<string, Promise<unknown>>();
/** По одному обновлению токена за раз, во всех процессах сервера: у многих сервисов ключ обновления одноразовый, и второе обновление отобрало бы доступ. */
async function alone<T>(sql: Sql, id: string, work: () => Promise<T>): Promise<T> {
  const before = locks.get(id) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(() => inTurn(sql, `login:${id}`, work));
  locks.set(id, mine);
  try {
    return await mine;
  } finally {
    if (locks.get(id) === mine) locks.delete(id);
  }
}

/** Токен для запросов к сервису. Просроченный обновляется, а если не вышло, просит войти заново. */
export function tokenOf(sql: Sql, c: Connection): AuthProvider {
  return {
    async token() {
      if (!c.login.tokens) throw needLogin(c);
      return c.login.tokens.access_token;
    },
    onUnauthorized: ({ fetchFn }) => alone(sql, c.id, async () => {
      const used = c.login.tokens?.access_token;
      c.login = (await loadConnection(sql, c.id)).login;
      // Пока мы ждали, токен обновил кто-то другой.
      if (c.login.tokens && c.login.tokens.access_token !== used) return;
      await auth(provider(c, { save: sql }), { serverUrl: c.url, fetchFn });
    }),
  };
}
