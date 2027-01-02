// Поддельный мост Instagram. Ведёт себя так, как показали живая проба 1 января 2027 и исходники mautrix-instagram v0.2612.0 с mautrix-go v0.34.0: вход шагами, «Запросы», звонок двумя строками без признака, предел в 1000 знаков.
// К Instagram не обращается. Чего вживую не видели, помечено словами «по исходникам».
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { NumberView } from '@crm/shared/messengers';
import { BRIDGE_REQUESTS, BRIDGES, type BridgeDoor } from '@crm/shared/upgrade/bridges';
import { ok } from './channels-kit.ts';
import type { TestApp } from './helpers.ts';
import { ADMIN, FakeBridge, numberView, roomOf, until, type Answer, type Going, type News, type Someone, type Wire } from './messengers-kit.ts';

/** Внутренние тексты ошибок. Именно их, а не слова для человека, мост отдаёт в отметке об отправке: bridgev2/messagestatus.go, ToCheckpoint. */
export const INFO = {
  away: 'client is nil', socket: 'dgw: socket is not open', silent: 'dgw: ack timed out', closed: 'dgw: stream closed before ack', late: 'context deadline exceeded', often: 'maximum retries reached: server returned unexpected HTTP status 429',
  out: 'access token is no longer valid: redirected', challenge: 'challenge required', checkpoint: 'checkpoint required', consent: 'consent required', suspended: 'account suspended',
  rejected: '1357031: This content is no longer available', gone: 'failed to fetch IGIDs: instagram thread not found', request: 'maximum retries reached: failed to send request: EOF', graphql: 'graphql error at xig.send: Something went wrong', odd: 'something nobody has seen before',
} as const;
/** Картинка в одну точку. */
export const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Что Instagram попросит после имени и пароля, по порядку. code: верный ответ. back: рядом есть «другой способ». */
export type IgStep =
  | { ask: 'otp_code' | 'sms' | 'whatsapp' | 'totp' | 'backup_code'; code: string; back?: true }
  /** Приходит перед полем кода. Ответ «Try another way» ведёт к выбору способа. */
  | { ask: 'code_action' }
  | { ask: 'mfa_type' | 'choose_contact_point' | 'account_selection' | 'dialog'; options: string[] }
  | { ask: 'confirmation_action' }
  | { ask: 'captcha'; code: string; sound?: true }
  /** Ждёт, пока вход подтвердят на телефоне: confirm(). */
  | { ask: 'afad_wait'; back?: true }
  | { ask: 'recaptcha' | 'web_challenge' }
  /** Вход на этом заканчивается: FI.MAU.META_RATE_LIMITED. */
  | { fail: string; status?: number };
/** id поля каждого шага. */
const FIELD: Record<string, string> = { otp_code: 'otp_code', sms: 'sms_code', whatsapp: 'whatsapp_code', totp: 'totp_code', backup_code: 'backup_code', mfa_type: 'mfatype', choose_contact_point: 'contact_point', account_selection: 'account', dialog: 'dialog_action' };
const SAY: Record<string, string> = {
  otp_code: 'Enter the security code Instagram sent you', sms: 'Enter the SMS code sent to your phone number', whatsapp: 'Enter the code sent to you on WhatsApp', totp: 'Enter a six-digit code from your authenticator app', backup_code: 'Enter one of your two-factor backup codes.',
  mfa_type: 'Choose how to finish signing in', choose_contact_point: 'Choose where to receive an MFA code', account_selection: 'Choose the Instagram account to connect', dialog: 'Instagram requires a confirmation.',
};
const CAA = 'fi.mau.meta.instagram.caa.';

/** Сообщение на стороне Instagram. given: мост уже отдал его CRM. lost: мост его отрезал и не отдаст никогда. */
interface Said { news: News; given: boolean; lost?: true }
/** Переписка на стороне Instagram: CRM о ней может и не знать. */
interface Chat {
  who: Someone;
  group?: string;
  /** Лежит в «Запросах»: мы ещё не ответили. */
  request: boolean;
  list: Said[];
}
/** Сколько чатов и сообщений мост берёт за раз. */
const INBOX = 15;
const PART = 6;
const PAGE = 20;

export class FakeInsta extends FakeBridge {
  /** Номер аккаунта, в который войдут. */
  own = '17841400000000001';
  username = 'shop';
  password = 'верный-пароль-7';
  /** Что Instagram ответит на неверный пароль: форма с именем и паролем, отдельная страница пароля или окно с кнопками. */
  wrongAs: 'email_password' | 'password' | 'dialog' = 'email_password';
  /** Дополнительные шаги следующего входа. */
  steps: IgStep[] = [];
  /** Сколько раз пароль ушёл в Instagram. Повтор того же шага сюда не добавляет ничего. */
  tries = 0;
  /** Столько следующих ответов на шаги до CRM не дойдёт: соединение оборвётся, а мост своё дело сделает. */
  lose = 0;
  /** Через сколько миллисекунд после входа мост узнаёт @имя. */
  nickAfter = 200;
  /** Мост перезапустили: прежнего входа он не помнит. */
  forgot = false;
  /** Переписки на стороне Instagram: номер чата → чат. */
  chats = new Map<string, Chat>();
  /** Отметки присмотра о «Запросах», как BridgePulse.requests. */
  marks: string[] = [];
  /** Журнал моста: то, из чего присмотр берёт отметки. В нём имена и номера, дальше присмотра они уйти не должны. */
  log: Wire[] = [];
  print: (x: Wire) => void = () => {};
  /** Что мост потерял молча: подпись к файлу, цитата у документа. */
  dropped: string[] = [];
  /** Какие запросы приняты и в каком порядке: чаты. */
  accepted: string[] = [];
  /** Сколько раз искали людей. */
  searches = 0;
  /** Последний шаг каждого входа и чем он кончился: повтор того же шага мост не выполняет, а отвечает тем же. */
  private answered = new Map<string, { step: string; txn: string | null; end: Promise<[number, Wire]> }>();
  private edits = new Map<string, number>();

  constructor(given?: BridgeDoor) {
    super(given, 'ig');
    this.self = { name: 'Магазин', username: this.username };
  }
  protected override pulseMore(): Wire { return { requests: this.marks }; }
  protected override isGroup(_chat: string, x: Pick<News, 'group'>): boolean { return x.group !== undefined; }
  protected override channelMore(chat: string): Wire { return this.chats.get(chat)?.request ? { 'com.beeper.message_request': true } : {}; }

  // ——— Вход ———

  private deny(code: string, body: Wire, status = 400): [number, Wire] {
    this.going = null;
    // Настоящий мост чужих слов в ошибку не вписывает, но полагаться на это CRM не должна: пароль не может оказаться ни в журнале, ни в базе.
    return [status, { errcode: code, error: `Login failed: ${JSON.stringify(body)}` }];
  }
  private caa(g: Going, name: string, x: Wire, instructions = SAY[name] ?? '', wrong = ''): [number, Wire] {
    return this.show(g, { step_id: `${CAA}${name}`, instructions: wrong ? `${wrong}. ${instructions}` : instructions, ...x });
  }
  private fields(list: Wire[], more: Wire = {}): Wire { return { type: 'user_input', user_input: { fields: list, attachments: null, ...more } }; }
  private credentials(g: Going, wrong = ''): [number, Wire] {
    const list = [{ type: 'username', id: 'username', name: 'Email or username' }, { type: 'password', id: 'password', name: 'Password' }];
    return this.show(g, { step_id: wrong ? `${CAA}email_password` : 'fi.mau.meta.instagram.credentials', instructions: `${wrong ? `${wrong}. ` : ''}Enter your Instagram email or username and password.`, ...this.fields(list) });
  }
  private plan: IgStep[] = [];
  /** Следующий шаг, а когда они кончились, вход. */
  private question(g: Going, body: Wire, wrong = ''): [number, Wire] | Promise<[number, Wire]> {
    const s = this.plan[0];
    if (!s) return this.enter(g);
    if ('fail' in s) { this.plan = []; return this.deny(s.fail, body, s.status); }
    const back = 'back' in s && s.back ? { can_cancel: true } : {};
    switch (s.ask) {
      case 'code_action': return this.caa(g, s.ask, this.fields([{ type: 'select', id: 'code_action', name: 'Verification code', options: ['Enter code', 'Get a new code', 'Try another way'], default_value: 'Enter code' }]), 'Enter the security code Instagram sent you', wrong);
      case 'confirmation_action': return this.caa(g, s.ask, this.fields([{ type: 'select', id: 'confirmation_action', name: 'Verification method', options: ['Try another way'] }]), 'Instagram sent a sign-in link by SMS. To use a different verification method, choose Try another way.', wrong);
      case 'mfa_type': case 'choose_contact_point': case 'account_selection': case 'dialog': return this.caa(g, s.ask, this.fields([{ type: 'select', id: FIELD[s.ask], name: 'Choose', options: s.options }]), undefined, wrong);
      case 'captcha': return this.caa(g, s.ask, this.fields([{ type: 'captcha_code', id: 'captcha_code', name: 'Captcha code' }], { attachments: [
        { type: 'm.image', filename: 'captcha.png', content: DOT.toString('base64'), info: { mimetype: 'image/png', w: 1, h: 1, size: DOT.length } },
        ...(s.sound ? [{ type: 'm.audio', filename: 'captcha.mp3', content: Buffer.from('звук').toString('base64'), info: { mimetype: 'audio/mpeg', size: 8 } }] : []),
      ] }), wrong ? `${wrong}` : 'Instagram requires solving a captcha');
      case 'afad_wait': return this.caa(g, s.ask, { type: 'display_and_wait', display_and_wait: { type: 'nothing', ...back } }, 'Check your notifications on another device');
      case 'recaptcha': return this.caa(g, s.ask, { type: 'cookies', cookies: { url: 'https://www.instagram.com/', fields: [] } }, 'Complete the Google reCAPTCHA challenge.');
      case 'web_challenge': return this.show(g, { step_id: 'fi.mau.meta.instagram.web_challenge', type: 'cookies', cookies: { url: 'https://www.instagram.com/challenge/', fields: [] } });
      default: return this.caa(g, s.ask, this.fields([{ type: '2fa_code', id: FIELD[s.ask], name: 'Six-digit code' }], back), undefined, wrong);
    }
  }
  /** Вошли. @имя мост узнаёт чуть позже, а переписку начинает отдавать сразу. */
  private async enter(g: Going): Promise<[number, Wire]> {
    const { user } = g;
    const { own } = this;
    for (const [other, l] of [...this.logins]) if (l.phone === own && other !== user) { await this.tell(other, 'LOGGED_OUT', { reason: 'LOGIN_OVERRIDDEN_ANOTHER_USER' }); this.logins.delete(other); }
    const profile: Wire = { name: this.self?.name };
    this.logins.set(user, { phone: own, state: 'CONNECTED', profile });
    setTimeout(() => { profile.username = this.self?.username ?? this.username; }, this.nickAfter).unref();
    this.going = null;
    void this.tell(user, 'CONNECTED').then(() => this.inbox(own));
    await this.early?.();
    return [200, { login_id: g.id, type: 'complete', step_id: 'fi.mau.meta.complete', instructions: `Logged in as ${this.self?.name} (${own})`, complete: { user_login_id: own } }];
  }
  /** Один шаг. Так же, как у настоящего: ответ считается, даже если его никто не дождался. */
  private async pass(g: Going, body: Wire): Promise<[number, Wire]> {
    const at = String(g.step.step_id).replace(CAA, '').replace('fi.mau.meta.instagram.', '');
    if (at === 'credentials' || at === 'email_password' || at === 'password') {
      const empty = !body.password || (at !== 'password' && !body.username);
      // Пустое поле в сеть не уходит: мост сам показывает ту же форму.
      if (empty) return this.show(g, { ...g.step, instructions: 'Enter both your Instagram email or username and password.' });
      this.tries++;
      await this.think;
      if (this.going !== g) return [410, { errcode: 'FI.MAU.BRIDGE.LOGIN_CANCELLED' }];
      if (/^\+?\d{9,}$/.test(String(body.username ?? ''))) return this.deny('FI.MAU.META_PHONE_NUMBER', body);
      if (body.password === this.password) { this.plan = [...this.steps]; return this.question(g, body); }
      if (this.wrongAs === 'password') return this.caa(g, 'password', this.fields([{ type: 'password', id: 'password', name: 'Password' }]), 'Re-enter your Instagram password.', 'The password you entered is incorrect');
      if (this.wrongAs === 'dialog') { this.plan = [{ ask: 'dialog', options: ['OK', 'Forgot password?'] }]; return this.question(g, body); }
      return this.credentials(g, 'The password you entered is incorrect');
    }
    const s = this.plan[0];
    assert.ok(s && !('fail' in s));
    await this.think;
    const said = String(Object.values(body)[0] ?? '');
    if (at === 'dialog' && this.wrongAs === 'dialog') { this.plan = []; return this.credentials(g, 'The password you entered is incorrect'); }
    if (at === 'code_action' || at === 'confirmation_action') {
      if (said === 'Get a new code') return this.caa(g, at, { type: g.step.type, user_input: g.step.user_input }, 'Instagram is sending a new code');
      this.plan = said === 'Try another way' ? [{ ask: 'mfa_type', options: ['Text message', 'Authentication app', 'WhatsApp'] }, { ask: 'sms', code: '111111' }] : this.plan.slice(1);
      return this.question(g, body);
    }
    if ('options' in s && !s.options.includes(said)) return this.deny('M_UNKNOWN', body, 500);
    if ('code' in s && said !== s.code) return this.question(g, body, s.ask === 'captcha' ? 'Instagram rejected that captcha solution' : 'Instagram rejected that code');
    this.plan.shift();
    return this.question(g, body);
  }
  protected override async answerStep(path: string, txn: string | null, body: Wire): Promise<[number, Wire]> {
    const [login, step, end] = path.split('/login/step/')[1].split('/').map(decodeURIComponent);
    if (this.forgot) return [410, { errcode: 'FI.MAU.BRIDGE.LOGIN_LOST' }];
    const was = this.answered.get(login);
    const give = async (x: Promise<[number, Wire]>): Promise<[number, Wire]> => { const r = await x; return this.lose > 0 && this.lose-- ? [0, {}] : r; };
    // Тот же шаг с той же меткой: второй раз в сеть он не идёт, итог прежний. Помнит мост и законченный вход.
    if (was && was.step === step && was.txn === txn && end !== 'cancel') return give(was.end);
    const g = this.going;
    if (!g || g.id !== login) return [404, { errcode: 'M_NOT_FOUND' }];
    if (g.step.step_id !== step || (txn && g.step.txn_id !== txn)) return [400, { errcode: 'M_BAD_STATE' }];
    if (end === 'cancel') {
      if (!g.step.display_and_wait?.can_cancel && !g.step.user_input?.can_cancel) return [400, { errcode: 'M_BAD_STATE' }];
      const { wait } = g;
      g.wait = null;
      wait?.([409, { errcode: 'FI.MAU.BRIDGE.LOGIN_STEP_CANCELLED' }]);
      this.plan = [{ ask: 'mfa_type', options: ['Text message', 'Authentication app'] }, { ask: 'sms', code: '111111' }];
      return this.question(g, {});
    }
    if (end !== g.step.type) return [400, { errcode: 'M_BAD_STATE' }];
    const run = end === 'user_input' ? this.pass(g, body) : new Promise<string | null | [number, Wire]>((done) => { g.wait = done; }).then((x) => { if (Array.isArray(x)) return x; this.plan.shift(); return this.question(g, {}); });
    this.answered.set(login, { step, txn, end: run });
    return give(run);
  }

  // ——— Переписка на стороне Instagram ———

  /** Чат, который уже был в Instagram до подключения. */
  seed(chat: string, who: Someone, list: News[] | string[], o: { group?: string; request?: boolean; ago?: number } = {}): void {
    const start = Date.now() - (o.ago ?? 86_400_000);
    this.chats.set(chat, { who, ...(o.group === undefined ? {} : { group: o.group }), request: !!o.request, list: list.map((x, i) => ({ given: false, news: { chat, ts: start + i * 60_000, ...(typeof x === 'string' ? { text: x } : x) } })) });
  }
  private chatOf(x: News): Chat {
    const c = this.chats.get(x.chat) ?? { who: {}, ...(x.group === undefined ? {} : { group: x.group }), request: false, list: [] };
    for (const k of ['name', 'nick'] as const) if (x[k] !== undefined) c.who[k] = x[k];
    this.chats.set(x.chat, c);
    return c;
  }
  private lastTs = (c: Chat): number => Math.max(0, ...c.list.filter((m) => m.given).map((m) => m.news.ts ?? 0));
  /** Одно сообщение уходит в CRM. О человеке мост рассказывает вместе с первым. */
  private async give(own: string, chat: string, m: Said): Promise<Answer> {
    const c = this.chats.get(chat)!;
    const first = !this.rooms.has(roomOf(chat, own));
    const r = await super.happen(own, { ...m.news, chat, ...(first ? { name: c.who.name, nick: c.who.nick } : {}), ...(c.group === undefined ? {} : { group: c.group }) });
    m.given = r.status === 200;
    return r;
  }
  /**
   * Догрузка: новый чат приходит страницей, а в известный только то, что новее последнего записанного. Остальное мост отрезает навсегда.
   * Возвращает, что ответила CRM на последнее.
   */
  private async fill(own: string, chat: string, most: number): Promise<Answer | null> {
    const c = this.chats.get(chat)!;
    const after = this.rooms.has(roomOf(chat, own)) ? this.lastTs(c) : 0;
    let r: Answer | null = null;
    for (const m of c.list) if (!m.given && (m.news.ts ?? 0) < after) m.lost = true;
    for (const m of c.list.filter((x) => !x.given && !x.lost).slice(-most)) r = await this.give(own, chat, m);
    return r;
  }
  /** Сразу после входа: 15 последних чатов «Входящих», до 6 сообщений в каждом. Запросов среди них нет. */
  private async inbox(own: string): Promise<void> {
    const list = [...this.chats].filter(([, c]) => !c.request && c.list.length).sort(([, a], [, b]) => (b.list.at(-1)!.news.ts ?? 0) - (a.list.at(-1)!.news.ts ?? 0)).slice(0, INBOX);
    for (const [chat] of list) await this.fill(own, chat, PART);
  }
  /** Сообщение в обычном чате: приходит сразу. Чат CRM не знаком: мост берёт его страницей. */
  override async happen(own: string, x: News): Promise<Answer> {
    if (x.redact) return super.happen(own, x);
    const c = this.chatOf(x);
    const m: Said = { news: { ...x, ts: x.ts ?? Date.now() }, given: false };
    c.list.push(m);
    if (!this.rooms.has(roomOf(x.chat, own))) return (await this.fill(own, x.chat, PAGE)) ?? { status: 0, body: {} };
    return this.give(own, x.chat, m);
  }

  // ——— «Запросы» ———

  private write(level: string, message: string, more: Wire = {}): void {
    const x = { level, time: new Date().toISOString(), component: 'instameow', ...more, message };
    this.log.push(x);
    this.print(x);
  }
  /** Instagram прислал пустую отметку, и мост один раз спросил список. Строк в журнале несколько, отметка одна. */
  private mark(found: string | null): void {
    this.marks = [...this.marks, new Date().toISOString()].slice(-BRIDGE_REQUESTS);
    if (!found) return this.write('debug', 'No message requests found');
    const about = { resync_source: 'native request', portal_id: found, thread_igid: `340282366841710300949128${found}`, ghost_name: this.chats.get(found)?.who.name };
    const fresh = !this.rooms.has(roomOf(found, this.own));
    this.write(fresh ? 'info' : 'debug', fresh ? 'Creating Matrix room' : 'Handling remote event', { ...about, ...(fresh ? { action: 'create matrix room' } : {}) });
    if (fresh) this.write('info', 'Matrix room created', about);
    this.write('info', 'Fetching messages for forward backfill', about);
  }
  /**
   * Написал новый человек: сообщение легло в «Запросы». Instagram говорит только «там что-то есть», и мост забирает из списка один чат, самый свежий.
   * late: список отстал, нужного чата в нём ещё нет. Тогда мост приносит соседний старый запрос или не находит ничего. Сообщение остаётся в телефоне, пока его не приведут: arrive, call или следующее такое же.
   */
  async request(own: string, x: News, o: { late?: boolean } = {}): Promise<Answer | null> {
    const c = this.chatOf(x);
    const known = [...this.chats].filter(([, y]) => y.request && y.list.length);
    c.request = true;
    c.list.push({ news: { ...x, ts: x.ts ?? Date.now() }, given: false });
    const seen = o.late ? known : [...known.filter(([id]) => id !== x.chat), [x.chat, c] as const];
    const top = seen.toSorted(([, a], [, b]) => (b.list.at(-1)!.news.ts ?? 0) - (a.list.at(-1)!.news.ts ?? 0))[0]?.[0] ?? null;
    this.mark(top);
    // Сам этот чат в отставшем списке стоит по-старому: нового в нём не видно.
    return top && !(o.late && top === x.chat) ? this.fill(own, top, top === x.chat ? PAGE : 5) : null;
  }
  /** Потерянное всё-таки дошло: человек написал ещё раз, или ему ответили с телефона. */
  arrive = (own: string, chat: string): Promise<Answer | null> => this.fill(own, chat, PAGE);

  // ——— Звонок, истории и публикации ———

  private notice = (own: string, chat: string, body: string, me = false, ts = Date.now()): Promise<Answer> => this.happen(own, { chat, me, ts, content: { msgtype: 'm.notice', body } });
  /**
   * Звонок: две обычные строки от самого Instagram, и признака звонка нет ни в одной. Событие приходит с номером чата, поэтому незнакомый чат мост догружает целиком, а в знакомом старше звонка уже ничего не принесёт.
   * words: сами слова. Вживую известны только их длины, 24 и 16 знаков у второй строки.
   */
  async call(own: string, chat: string, o: { missed?: boolean; video?: boolean; me?: boolean; pause?: number; words?: [string, string]; end?: boolean } = {}): Promise<string[]> {
    const [kind, name] = [o.video ? 'video' : 'audio', o.me ? 'You' : (this.chats.get(chat)?.who.name ?? 'Instagram user')];
    const [start, end] = o.words ?? [`${name} started ${o.video ? 'a' : 'an'} ${kind} call`, o.missed === false ? `${o.video ? 'Video' : 'Audio'} call ended` : `You missed ${o.video ? 'a' : 'an'} ${kind} call`];
    const c = this.chats.get(chat);
    if (c && this.rooms.has(roomOf(chat, own))) for (const m of c.list) if (!m.given) m.lost = true;
    const out = [await this.notice(own, chat, start, o.me)];
    if (o.end !== false) {
      await sleep(o.pause ?? 30);
      out.push(await this.notice(own, chat, end, o.me));
    }
    return out.map((r) => String(r.body.event_id ?? ''));
  }
  private async picture(own: string, chat: string, me: boolean): Promise<string> {
    const who = me ? ([...this.logins].find(([, l]) => l.phone === own)?.[0] ?? '') : this.ghost(chat);
    return String((await this.ask('POST', '/_matrix/media/v3/upload?filename=preview.jpg', undefined, who, { raw: Buffer.alloc(3961, 7), type: 'image/jpeg' })).body.content_uri);
  }
  /** Ответ на историю. В body только слова клиента, история это предпросмотр ссылки, кадр выложен заранее. quote: надпись Instagram цитатой, у нашего входа она бывает не всегда. owner: чья история, пусто: в ссылке имени нет. */
  async story(own: string, chat: string, text: string, o: { owner?: string; quote?: string; me?: boolean } = {}): Promise<Answer> {
    const url = `https://www.instagram.com/stories/${o.owner === undefined ? `${this.username}/` : o.owner ? `${o.owner}/` : ''}3512345678901234567/`;
    const img = await this.picture(own, chat, !!o.me);
    return this.happen(own, { chat, me: o.me, content: {
      msgtype: 'm.text', body: text, 'com.beeper.linkpreviews': [{ matched_url: url, 'og:url': url, 'og:title': '', 'og:image': img, 'og:image:width': 240, 'og:image:height': 426, 'og:image:type': 'image/jpeg', 'matrix:image:size': 3961 }],
      ...(o.quote ? { formatted_body: `<blockquote>${o.quote}</blockquote>` } : {}),
    } });
  }
  /** Чужая публикация, ролик, профиль или история без слов. text: слова клиента, они приходят вторым сообщением. bare: картинки нет, и вместо неё текст самого Instagram. */
  async share(own: string, chat: string, kind: 'post' | 'reel' | 'story' | 'profile' | 'music', o: { owner?: string; text?: string; me?: boolean; bare?: boolean } = {}): Promise<Answer[]> {
    const owner = o.owner ?? 'nasa';
    const url = { post: 'https://www.instagram.com/p/DAbCdEfGhIj/', reel: 'https://www.instagram.com/reel/DAbCdEfGhIj/', story: `https://www.instagram.com/stories/${owner ? `${owner}/` : ''}3512345678901234567/`, profile: `https://www.instagram.com/${owner}/`, music: 'https://www.instagram.com/reels/audio/1234567890/' }[kind];
    const title = 'Words of Instagram about this post';
    const body = `${title}\n\n${url}`;
    const html = `<strong>${title}</strong><p><a href="${url}?igsh=1&amp;x=2">${url}</a></p>`;
    const known = ['post', 'reel', 'story'].includes(kind);
    const list: News[] = [{ chat, me: o.me, content: o.bare ? { msgtype: 'm.text', body, format: 'org.matrix.custom.html', formatted_body: html, 'com.beeper.meta.full_post_title': title } : {
      msgtype: 'm.image', body, format: 'org.matrix.custom.html', formatted_body: html, url: await this.picture(own, chat, !!o.me), info: { mimetype: 'image/jpeg', w: 240, h: 426 },
      external_url: url, 'com.beeper.meta.full_post_title': title, 'fi.mau.instagram.xma_fetch_status': known ? 'skip' : 'unrecognized type', ...(known ? { 'com.beeper.unresolved_media': { kind: 'permanent', ...(kind === 'reel' ? { media_type: 'video' } : {}) } } : {}),
    } }, ...(o.text ? [{ chat, me: o.me, text: o.text }] : [])];
    const out: Answer[] = [];
    for (const x of list) out.push(await this.happen(own, x));
    return out;
  }
  /** Снимок на один просмотр: вместо него слова моста без единой пометки. */
  once = (own: string, chat: string, kind: 'image' | 'video' = 'image'): Promise<Answer> => this.notice(own, chat, `This ${kind} can only be viewed once. Use the Instagram app to view.`);
  /** Чего мост не понял: слова и то, что прислал Instagram, ключом рядом. */
  odd = (own: string, chat: string, body = 'Unsupported message. Use the Instagram app to view.'): Promise<Answer> => this.happen(own, { chat, content: { msgtype: 'm.notice', body, 'fi.mau.meta.unsupported_slide_content': { a: 1 } } });
  /** Голосовое приходит под видом видео. */
  voice = (own: string, chat: string, seconds = 3): Promise<Answer> => this.happen(own, { chat, file: { name: 'audioclip-1700000000-3000.mp4', mime: 'video/mp4', data: Buffer.from(`голос ${seconds}`), voice: true }, content: { msgtype: 'm.audio', info: { mimetype: 'video/mp4', duration: seconds * 1000 }, 'org.matrix.msc1767.audio': { duration: seconds * 1000, waveform: [] } } });

  // ——— Запросы от CRM ———

  protected override async serve(method: string, url: URL, token: string, body: Wire): Promise<[number, unknown]> {
    const path = url.pathname;
    const user = url.searchParams.get('user_id') ?? '';
    const provision = path.startsWith('/_matrix/provision/');
    if (!provision || token !== `Bearer ${this.door.shared}` || /\/(whoami|login\/cancel\/.*)$/.test(path)) return super.serve(method, url, token, body);
    this.asked.push(`${method} ${path}`);
    const own = this.logins.get(user)?.phone;
    const start = /\/login\/start\/(.+)$/.exec(path)?.[1];
    if (start) {
      if (start !== 'android') return [404, { errcode: 'M_NOT_FOUND' }];
      if (this.mute) await new Promise(() => {});
      this.drop([410, { errcode: 'FI.MAU.BRIDGE.LOGIN_CANCELLED' }]);
      this.forgot = false;
      // В Instagram на этом шаге ещё ничего не уходит: первую форму рисует сам мост.
      this.going = { user, id: `L${++this.logged}`, phone: '', step: {}, left: [], wait: null };
      return this.credentials(this.going);
    }
    if (path.includes('/login/step/')) return this.answerStep(path, url.searchParams.get('txn_id'), body);
    if (path.includes('/logout/')) {
      this.asked.pop();
      const r = await super.serve(method, url, token, body);
      // После выхода мост забывает чаты этого аккаунта и при новом входе отдаст их заново, под другими номерами.
      if (own && !this.logins.has(user)) { for (const [chat, c] of this.chats) { this.rooms.delete(roomOf(chat, own)); for (const m of c.list) m.given = false; } }
      return r;
    }
    // Такого запроса у моста Instagram нет.
    if (path.endsWith('/contacts')) return [404, { errcode: 'M_UNRECOGNIZED' }];
    if (path.includes('/resolve_media')) { this.broken = 'чужую историю открыли: её автор это увидит'; return [200, {}]; }
    if (!own) return [400, { errcode: 'FI.MAU.NOT_LOGGED_IN' }];
    if (path.endsWith('/search_users')) {
      this.searches++;
      const q = String(body.query ?? '').toLowerCase();
      const found = [...this.chats].filter(([, c]) => c.group === undefined && (c.who.nick?.toLowerCase().includes(q) || c.who.name?.toLowerCase().includes(q)));
      // Профиль каждого найденного, и похожих тоже, попадает в CRM ещё до ответа. Бот это или нет, поиск не говорит.
      for (const [chat, c] of found) await this.meet(chat, c.who);
      return [200, { results: found.map(([chat]) => { const x = this.cardOf(this.ghost(chat)); return { ...x, ...(this.rooms.has(roomOf(chat, own)) ? { dm_room_mxid: roomOf(chat, own) } : {}) }; }) }];
    }
    const dm = /\/create_dm\/(.+)$/.exec(path);
    if (dm) {
      // Понимает только внутренний номер: @имя сначала ищут.
      const chat = decodeURIComponent(dm[1]).replace(/^@instagram_(\d+):crm\.local$/, '$1');
      if (!/^\d+$/.test(chat)) return [400, { errcode: 'M_INVALID_PARAM' }];
      const answer = { ...this.cardOf(this.ghost(chat)), dm_room_mxid: roomOf(chat, own) };
      if (this.rooms.has(roomOf(chat, own))) return [200, answer];
      if (this.missing.has(chat) || !this.chats.has(chat)) return [404, { errcode: 'M_NOT_FOUND' }];
      const c = this.chats.get(chat)!;
      const made = await this.open(chat, own, { name: c.who.name, nick: c.who.nick });
      if (made.status !== 200) return [500, { errcode: 'M_UNKNOWN' }];
      await this.fill(own, chat, PAGE);
      return [201, answer];
    }
    const who = /\/resolve_identifier\/(.+)$/.exec(path)?.[1];
    // Отвечает из своей базы. О незнакомом тоже отвечает, но без имени.
    if (who) { const id = decodeURIComponent(who); return /^@instagram_\d+:crm\.local$/.test(id) ? [200, this.told.has(id) ? this.cardOf(id) : { id: id.replace(/\D/g, ''), name: '', mxid: id }] : [400, { errcode: 'M_INVALID_PARAM' }]; }
    return [404, { errcode: 'M_UNRECOGNIZED' }];
  }
  protected override async outgoing(e: Wire): Promise<void> {
    if (e.sender === ADMIN) return super.outgoing(e);
    this.got.push(e);
    if (!this.rooms.has(e.room_id)) return void this.check(e, 'BRIDGE', 'PERM_FAILURE', 'room is not a portal');
    if (this.fate === 'silent') return;
    await this.check(e, 'BRIDGE', 'SUCCESS');
    const n = BigInt(/^~txn:network:(\d+)$/.exec(e.event_id)?.[1] ?? '0');
    // Сверху в этом числе время. С любым другим Instagram сообщение не свяжет.
    if (n <= 0n || n >= 2n ** 63n || Math.abs(Number(n >> 22n) - Date.now()) > 400 * 86_400_000) return void (this.broken = 'номер посылки не похож на время');
    const fresh = e.content?.['m.relates_to']?.rel_type !== 'm.replace' && e.type === 'm.room.message';
    const said = (e.content?.['m.new_content'] ?? e.content ?? {}) as Wire;
    const mime = String(said.info?.mimetype ?? '').split(';')[0];
    const no = (info: string, status = 'PERM_FAILURE') => void this.check(e, 'REMOTE', status, info);
    if (said.url) {
      const list: Record<string, RegExp> = { 'm.image': /^image\/(jpeg|png|gif|webp)$/, 'm.video': /^video\/(mp4|quicktime|webm|ogg)$/, 'm.audio': /^audio\/(mp4|mpeg|aac|wav|x-wav)$/ };
      if (list[said.msgtype] && !list[said.msgtype].test(mime)) return no(`unsupported media type (${mime} in ${said.msgtype})`, 'UNSUPPORTED');
      if (Number(said.info?.size) > 25_000_000) return no('media too large: 25000001', 'UNSUPPORTED');
      // Подпись мост теряет молча, у документа и у звука, который не голосовое, ещё и цитату.
      if (said.filename !== undefined && said.body !== said.filename) this.dropped.push(`подпись: ${said.body}`);
      const voice = said.msgtype === 'm.audio' && said['org.matrix.msc3245.voice'] && mime === 'audio/mp4';
      if ((said.msgtype === 'm.file' || (said.msgtype === 'm.audio' && !voice)) && e.content['m.relates_to']?.['m.in_reply_to']) this.dropped.push('цитата');
    } else if (said.msgtype === 'm.text' && String(said.body).length > 1000) {
      // Длину мост не проверяет, и чем это кончится в Instagram, неизвестно: до моста такое доходить не должно.
      this.broken = 'текст длиннее 1000 знаков';
      return no('server returned unexpected HTTP status 400');
    }
    const chat = e.room_id.slice(1).split('.')[0];
    const c = this.chats.get(chat);
    // Первый ответ сам принимает запрос, ещё до отправки.
    if (fresh && c?.request) {
      c.request = false;
      this.accepted.push(chat);
      await this.ask('PUT', `${this.at(chat, this.own)}/state/m.bridge/fi.mau.instagram`, this.aboutChat(chat, this.own));
    }
    // Это число у моста уже записано: сообщение дошло прошлой попыткой.
    if (this.reached.includes(e.event_id)) return void this.check(e, 'REMOTE', 'SUCCESS');
    if (typeof this.fate === 'object') return no(this.fate.info, this.fate.status);
    if (!fresh && e.type === 'm.room.message') {
      const target = String(e.content['m.relates_to'].event_id);
      const done = (this.edits.get(target) ?? 0) + 1;
      // Больше пяти правок Instagram не даёт, а мост их у этого входа не считает.
      if (done > 5) return no('server returned unexpected HTTP status 400');
      this.edits.set(target, done);
    }
    if (said.url) {
      const file = await this.ask('GET', `/_matrix/client/v1/media/download/${String(said.url).slice(6)}`, undefined, this.bot);
      if (file.status !== 200) return no('failed to download media: HTTP 404');
    }
    this.reached.push(e.event_id);
    // «Доставлено» у Instagram не бывает: дальше сразу «прочитано».
    await this.check(e, 'REMOTE', 'SUCCESS');
  }
}

/** Вход именем и паролем, как это делает человек. Возвращает то, на чём вход остановился: вопрос, ожидание или конец. */
export async function enterInsta(t: TestApp, b: FakeInsta, id: string, o: { username?: string; password?: string; personal?: string[] } = {}): Promise<NumberView> {
  await ok(t.admin.post(`/messengers/${id}/login`, { agree: 1, ...(o.personal ? { personal: o.personal } : {}) }));
  const n = await until(t, async () => { const x = await numberView(t, id); return x.login?.step === 'form' && x; });
  return answerInsta(t, id, n, { username: o.username ?? b.username, password: o.password ?? b.password });
}
/** Ответ на вопрос, который сейчас на экране. */
export async function answerInsta(t: TestApp, id: string, n: NumberView, values: Record<string, string>): Promise<NumberView> {
  await ok(t.admin.post(`/messengers/${id}/login/step`, { key: n.login!.key, values }));
  return until(t, async () => { const x = await numberView(t, id); return x.login && !['starting', 'sending'].includes(x.login.step) && x; });
}
/** Новое подключение, которое уже вошло. */
export async function connectInsta(t: TestApp, b: FakeInsta, name: string, more: Record<string, unknown> = {}): Promise<string> {
  const { id } = await ok<{ id: string }>(t.admin.post('/channels/accounts', { channel: BRIDGES.ig.channel, name, data: { calls: 'wait' }, ...more }));
  const n = await enterInsta(t, b, id);
  assert.equal(n.login?.step, 'done', JSON.stringify(n.login));
  return id;
}
