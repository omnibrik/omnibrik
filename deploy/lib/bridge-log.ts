// Журнал моста без людей. Мост пишет туда телефоны, имена и адреса чатов, поэтому наружу идёт только то, что человек написать не мог:
// фразы из короткого списка целиком, слова из перечней и числа строгого вида. Всё остальное только считается.
// Мост Instagram пишет подробнее остальных: иначе он не скажет о «Запросах». Подробные строки (debug, trace) не печатаются никогда, из них берутся только отметки.
// Новая версия моста может назвать то же самое иначе, и CRM этого не заметит. Слова, на которых держатся отметки, проверка на GitHub ищет в самой программе: .github/scripts/bridges.mjs.
import type { BridgeNet, BridgeSign } from '@crm/shared/upgrade/bridges';

/** Фразы, по которым чинят. Остальные сотни рассказывают о ходе переписки и ремонту не помогают. */
const PHRASES = new Set([
  'Initializing bridge', 'Starting bridge', 'Shutting down bridge', 'Shutdown complete', 'Interrupt signal received from OS', 'Internal stop signal received', 'Configuration error',
  'Failed to start bridge', 'Failed to run post-migration updates', 'Failed to start existing user logins', 'Failed to initialize database connection', 'Failed to initialize database', 'Downgrading the bridge is not supported',
  'Starting unix socket HTTP listener', 'Error in HTTP listener', 'Failed to connect to homeserver, retrying in 10 seconds...', '/versions request failed with auth error', '/whoami request failed with unknown error', 'Unexpected user ID in whoami call',
  'The homeserver is outdated (supported spec versions are below minimum required by bridge)',
  'Starting user login', 'No user logins found', 'Failed to log out', 'Login completed with error', 'Login process timed out, deleting', 'QR code scanned without multidevice enabled', 'Timed out waiting for first QR', 'Timed out waiting for connection',
  'Sending delayed transient disconnect notice', 'Keepalive restored after timeouts, sending connected event', 'Not reconnecting as the maximum number of unknown error reconnects has been reached',
  'Failed to update global bridge state', 'Failed to update bridge state', 'Got disconnected event before QR codes ran out', 'Got client outdated error',
  'Request failed', 'Access', 'Handling event in appservice transaction channel is taking long',
  // Телеграм: связь, вход, отправка и выход.
  'Connecting client', 'Client running, starting updates', 'Client exited with error', 'Client exited unexpectedly', 'Update manager exited with error', 'Disconnect complete', 'Getting difference has been failing for a while, sending bridge state',
  'user does not have an auth key, sending bad credentials state', "Server didn't find our auth key, reconnecting", 'Login client exited with error', 'Telegram request failed', 'Flood wait error while getting difference',
  'failed to send message to Telegram', 'Telegram failed to process image, retrying as file', 'failed to logout on Telegram', 'Logged out and deleted user state',
  // Instagram: связь, проверки со стороны Instagram, вход, «Запросы» и выход.
  'Connection failed, reconnecting...', 'Delta handling failed, reconnecting after backoff', 'Failed to dispatch disconnected event, not reconnecting', 'Failed to establish main stream', 'Unauthorized error, not reconnecting', 'Failed to get seq ID', 'Failed to load index', 'Failed to fetch initial native inbox',
  'Periodic reconnect scheduled', 'Doing periodic reconnect', 'Got auth error event from request failing', 'Got unrecognized auth error event', 'Scheduled reconnect to check if the account state was resolved', 'Reconnecting to check if the account state was resolved',
  'Request failed, retrying', 'Request failed, giving up', 'Request failed, cannot be retried', 'Instagram CAA login request failed on the client', 'Unexpected error during Instagram CAA login flow', 'Failed to complete login step', 'Login was started before the bridge restarted',
  'Failed to fetch message requests', 'Failed to queue message request resync', 'Failed to log out of Instagram',
]);
const LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'panic']);
const PARTS = new Set(['analytics', 'backfill queue', 'crypto', 'debug api', 'disappear loop', 'instagram_login', 'instameow', 'main', 'matrix_state', 'provisioning', 'qr login', 'telegram', 'telegram_client', 'typing updater', 'whatsapp', 'whatsmeow']);
/** Вид ошибки. В её тексте бывает что угодно, поэтому из него берётся только узнанное. */
const ERRORS = [
  /\bHTTP [1-5]\d\d\b/, /\bM_(?:BAD_JSON|EXCLUSIVE|FORBIDDEN|INVALID_PARAM|LIMIT_EXCEEDED|MISSING_TOKEN|NOT_FOUND|NOT_JSON|ROOM_IN_USE|TOO_LARGE|UNKNOWN|UNKNOWN_TOKEN|UNRECOGNIZED|USER_IN_USE)\b/, /rate-?overlimit/, /\binfo query returned status [1-5]\d\d\b/, /\bstatus code [1-5]\d\d\b/,
  /\bconnection (?:refused|reset)\b/, /\bno such (?:file|host)\b/, /\bcontext (?:canceled|deadline exceeded)\b/, /\btimed? ?out\b/, /\bEOF\b/, /\bnot-authorized\b/, /\bitem-not-found\b/, /\bdatabase is locked\b/, /\bdisk I\/O error\b/, /\bno space left on device\b/, /\bunsupported database schema version\b/,
  // Отказ самого Телеграма. Число после кода, например срок ожидания, не берём: вид у него уже не строгий.
  /\brpc error code -?\d{3}: [A-Z]{2,}(?:_[A-Z]+)+\b/,
  // Instagram: ответ сервера, чего он хочет от аккаунта, обрыв своего соединения и код, с которым закончился вход.
  /\bHTTP status [1-5]\d\d\b/, /\b(?:challenge|checkpoint|consent) required\b/, /\baccount suspended\b/, /\baccess token is no longer valid\b/, /\bdgw: (?:ack timed out|failed to dial socket|pong timeout|received (?:deauth|drain) frame|socket is not open|stream (?:already closed|closed before ack)|unauthorized)\b/, /\bFI\.MAU\.(?:META|IG)(?:_[A-Z]+)+(?=:|$)/,
];
/** Сервис просит обращаться реже. */
const LIMITED = /rate-?overlimit|\bstatus(?: code)? 429\b|\brpc error code \d{3}: (?:FLOOD_WAIT|FLOOD_PREMIUM_WAIT|PEER_FLOOD)\b|^Flood wait error while getting difference$/;
/** Мост ответил «готово», а сам сервис выхода не подтвердил. У каждого моста свои слова. */
export const STAYED: Partial<Record<BridgeNet, string>> = { wa: 'Failed to log out', tg: 'failed to logout on Telegram', ig: 'Failed to log out of Instagram' };
/**
 * Instagram говорит о «Запросах» пустой отметкой, и мост в ответ один раз берёт оттуда самый свежий чат. Об этом он пишет в журнал ровно одну из этих строк: взял (taken, с пометкой source) или не нашёл и не смог (empty).
 * Остальные строки с той же пометкой не в счёт: одно сообщение дало бы пять отметок. Чат, от которого CRM отказалась, тоже: «Dropping event as portal doesn't exist».
 */
export const REQUESTS = { source: 'native request', taken: ['Creating Matrix room', 'Handling remote event'], empty: ['No message requests found', 'Failed to fetch message requests', 'Failed to queue message request resync'] };

export interface LogLine {
  /** null: личного или лишнего в ней столько, что показывать нечего. */
  text: string | null;
  sign: BridgeSign | null;
  /** В «Запросах» что-то появилось: REQUESTS. */
  request?: true;
}
/** Одна строка журнала. О человеке из неё не узнать ничего, кроме длины. */
export function cleanLine(line: string): LogLine {
  let x: Record<string, unknown>;
  try {
    const raw = JSON.parse(line) as unknown;
    if (typeof raw !== 'object' || raw === null) throw new Error();
    x = raw as Record<string, unknown>;
  } catch {
    // Программа упала: первое слово её рассказа говорит об этом, остальное могло попасть туда из переписки.
    const word = /^(panic|fatal error|SIG[A-Z]{3,5}):/.exec(line)?.[1];
    return { text: word ? `panic ${word}` : null, sign: null };
  }
  const message = typeof x.message === 'string' ? x.message : '';
  const error = typeof x.error === 'string' ? x.error : '';
  const sign: BridgeSign | null = Object.values(STAYED).includes(message) ? 'logout' : LIMITED.test(message) || LIMITED.test(error) ? 'limited' : null;
  const marks: Omit<LogLine, 'text'> = { sign, ...(REQUESTS.empty.includes(message) || (x.resync_source === REQUESTS.source && REQUESTS.taken.includes(message)) ? { request: true } : {}) };
  const level = typeof x.level === 'string' && LEVELS.has(x.level) ? x.level : '-';
  if (level === 'debug' || level === 'trace') return { text: null, ...marks };
  const loud = ['warn', 'error', 'fatal', 'panic'].includes(level);
  const status = Number.isInteger(x.status_code) && (x.status_code as number) >= 100 && (x.status_code as number) < 600 ? (x.status_code as number) : null;
  const known = PHRASES.has(message);
  // Об удачных запросах журнал только засоряется: одним из них присмотр сам спрашивает о здоровье.
  if (!loud && !sign && (!known || (message === 'Access' && status !== null && status < 400))) return { text: null, ...marks };
  const kinds = error ? ERRORS.map((k) => k.exec(error)?.[0]).filter(Boolean).join('; ') || `${error.length} chars` : '';
  const facts = [
    ...[x.component, x.db_section].flatMap((p) => (typeof p === 'string' && PARTS.has(p) ? [p] : [])),
    ...(typeof x.method === 'string' && /^(GET|POST|PUT|DELETE)$/.test(x.method) ? [x.method] : []),
    ...(status === null ? [] : [String(status)]),
    ...(typeof x.duration === 'number' && x.duration >= 0 && x.duration < 1e7 ? [`${Math.round(x.duration)} ms`] : []),
    ...(typeof x.version === 'string' && /^v\d{1,2}(\.\d{1,4}){1,2}$/.test(x.version) ? [x.version] : []),
    ...(kinds ? [`error: ${kinds}`] : []),
  ];
  return { text: `${level} ${known ? message : `other, ${message.length} chars`}${facts.length ? ` | ${facts.join(', ')}` : ''}`, ...marks };
}
