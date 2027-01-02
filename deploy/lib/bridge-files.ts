// Тексты файлов для моста: его настройка, дополнение к службе systemd, описание рядом с программой. Только сборка, как в files.ts: ничего не читает и не запускает.
import { isIP } from 'node:net';
import { mark, tr } from '@crm/shared/i18n';
import { PROJECT } from '@crm/shared/project';
import { BRIDGE_LICENSE, BRIDGE_NEVER, BRIDGES, type BridgeApp, type BridgeDoor, type BridgeFile, type BridgeNeeds, type BridgeNet, type BridgeRelease } from '@crm/shared/upgrade/bridges';
import { userOf, VAR } from './files.ts';

/** CRM_MESSENGERS пускает мосты: то же правило, что у самой CRM (server/src/config.ts). Опечатка закрывает. */
export const allows = (value = ''): boolean => /^(|all)$/i.test(value.trim());

// ——— Настройка моста ———

/** Чем настройка одного моста отличается от другого. Остальное у них общее. Значения проверены на живом номере, менять их по одному и с пробой. */
interface NetConfig {
  bot: string;
  /** app: ключи приложения, которые компания получила у сервиса. Они нужны не всем: needsApp. */
  network: (app: BridgeApp | null) => Record<string, any>;
  backfill: Record<string, unknown>;
  /** О новом человеке в «Запросах» мост рассказывает только в журнале, и только подробном. Присмотр отдаёт отметки об этом вместе с пульсом, остальное из подробных строк не уходит никуда. */
  requests?: true;
  words: NetWords;
}
/** Где служба говорит о тех, кто работает через мост: в WhatsApp это номера, в остальных сетях аккаунты. */
interface NetWords {
  /** Мост ответил, а на связь они за {n} минут не вернулись. */
  quiet: string;
  /** Новая версия не заработала, и прежняя вернулась со своими прежними данными. */
  older: string;
  /** О чём спросить, прежде чем убрать мост. */
  remove: string;
}
const CONFIGS: Partial<Record<BridgeNet, NetConfig>> = {
  wa: {
    bot: 'whatsappbot',
    network: () => ({
      // Это имя человек ищет в телефоне, в «Связанных устройствах». Под браузер не маскируемся.
      os_name: PROJECT, browser_name: 'unknown',
      displayname_template: '{{or .FullName .BusinessName .PushName .RedactedPhone "-"}}',
      call_start_notices: true, identity_change_notices: false, send_presence_on_typing: false,
      enable_status_broadcast: false, disable_status_broadcast_send: true, url_previews: false, disable_view_once: true,
      max_member_sync: 0, initial_auto_reconnect: true, reset_unrecoverable_app_state: false, animated_sticker: { target: 'disable' },
      history_sync: { max_initial_conversations: 0, request_full_sync: false, media_requests: { auto_request_media: false }, backwards_on_demand: false },
    }),
    backfill: { enabled: false },
    words: {
      quiet: mark('Мост запустился, но номера за {n} {n|минуту|минуты|минут} не вернулись на связь'),
      older: mark('{why}. Работает прежняя версия с данными на миг обновления. Если номер не вернётся на связь, подключите его заново'),
      remove: mark('Мост уберётся вместе с ключами номеров. Переписка останется, а номера придётся подключить заново. Сначала отключите их на странице «Каналы»: иначе мост останется в «Связанных устройствах» телефона.'),
    },
  },
  tg: {
    bot: 'telegrambot',
    network: (app) => {
      if (!app) throw new Error('Мосту Телеграма нужны ключи приложения');
      return {
        api_id: app.id, api_hash: app.hash,
        // Это имя человек увидит в телефоне, в «Устройствах». Версия там самого моста: под Telegram Desktop не маскируемся.
        device_info: { device_model: PROJECT, system_version: '', app_version: 'auto', lang_code: 'en', system_lang_code: 'en' },
        // Слов «удалённый аккаунт» здесь быть не должно: CRM записала бы их вместо настоящего имени клиента. Дефис она считает пустым именем.
        displayname_template: '{{or .FullName .Username "-"}}',
        animated_sticker: { target: 'disable', convert_from_webm: false },
        // Ни старых чатов, ни участников групп.
        member_list: { max_initial_sync: 0, sync_broadcast_channels: false },
        sync: { update_limit: 0, create_limit: 0, login_sync_limit: 0, direct_chats: false, topic_update_limit: 0, topic_create_limit: 0 },
        takeout: { dialog_sync: false, forward_backfill: false, backward_backfill: false },
        max_telegram_delete: 95, saved_message_avatar: '',
        // Один аккаунт не переименует людей другого.
        contact_avatars: false, contact_names: false,
        bridge_communities: false, disable_view_once: true, video_url_preview_as_file: false,
      };
    },
    // Старую переписку не берёт, а написанное, пока мост стоял, догружает.
    backfill: { enabled: true, max_initial_messages: 0, max_catchup_messages: 100, queue: { enabled: false, manual: false } },
    words: {
      quiet: mark('Мост запустился, но аккаунты за {n} {n|минуту|минуты|минут} не вернулись на связь'),
      older: mark('{why}. Работает прежняя версия с данными на миг обновления. Если аккаунт не вернётся на связь, подключите его заново'),
      remove: mark('Мост уберётся вместе с ключами сеансов. Переписка и ключи с my.telegram.org останутся, а аккаунты придётся подключить заново. Сначала отключите их на странице «Каналы»: иначе сеанс CRM останется в телефоне, «Настройки», «Устройства».'),
    },
  },
  ig: {
    bot: 'instagrambot',
    network: () => ({
      // Кем мост представляется, настройки нет: приложением Instagram на телефоне, и человек видит это в предупреждении. Дефис CRM считает пустым именем.
      displayname_template: '{{or .DisplayName .Username "-"}}',
      proxy_media: false, proxy_other: false,
      min_full_reconnect_interval_seconds: 3600, force_refresh_interval_seconds: 72_000, cache_connection_state: true,
      // Чужие истории, публикации и ролики мост не открывает: автор истории увидел бы просмотр.
      disable_xma_backfill: true, disable_xma_always: true,
      // Ответов на вход в журнале быть не должно, даже с вырезанным паролем.
      disable_typing: false, disable_view_once: true, log_redacted_login_responses: false,
      // Старые чаты не листает.
      thread_backfill: { batch_count: 0, batch_delay: '2s', max_concurrent: 0 },
    }),
    // Ноль здесь нельзя: первое сообщение нового человека приходит только догрузкой. Написанное до подключения отсекает CRM.
    backfill: { enabled: true, max_initial_messages: 5, max_catchup_messages: 100, queue: { enabled: false, manual: false } },
    requests: true,
    words: {
      quiet: mark('Мост запустился, но аккаунты за {n} {n|минуту|минуты|минут} не вернулись на связь'),
      older: mark('{why}. Работает прежняя версия с данными на миг обновления. Если аккаунт не вернётся на связь, подключите его заново'),
      remove: mark('Мост уберётся вместе с ключами сеансов. Переписка останется, а аккаунты придётся подключить заново. Сначала отключите их на странице «Каналы»: иначе сеанс CRM останется в Instagram, в списке «Где вы вошли».'),
    },
  },
};
/** Сети, для которых эта версия умеет собрать настройку. Остальные в типах названы заранее. */
export const READY_NETS = Object.keys(CONFIGS) as readonly BridgeNet[];
const configOf = (net: BridgeNet): NetConfig => {
  const own = CONFIGS[net];
  if (!own) throw new Error(`Настройки для моста ${net} нет`);
  return own;
};
export const wordsFor = (net: BridgeNet): NetWords => configOf(net).words;
/** Мост этой сети отмечает в журнале «Запросы». */
export const tellsRequests = (net: BridgeNet): boolean => !!configOf(net).requests;
export interface ConfigPaths {
  /** Папка моста: база и ключи номеров. */
  data: string;
  /** Сокет CRM так, как его видит мост. */
  crm: string;
}
/** Это JSON, а мост читает его как YAML. Чаты из BRIDGE_NEVER закрыты до первого запуска: клиентов там не бывает. */
export const bridgeConfig = (door: BridgeDoor, needs: BridgeNeeds | null, at: ConfigPaths, app: BridgeApp | null = null) => ({
  network: configOf(door.net).network(app),
  homeserver: {
    address: `unix:${at.crm}`, domain: 'crm.local', software: 'standard',
    // Около 17 минут повторов. Дальше мост теряет принятое, поэтому раньше, через BRIDGE_PATIENCE, его останавливает присмотр.
    retry_limit: 8,
    status_endpoint: 'http://crm/_crm/state', message_send_checkpoint_endpoint: 'http://crm/_crm/sent',
  },
  appservice: { hostname: door.bridge, as_token: door.asToken, hs_token: door.hsToken, bot: { username: configOf(door.net).bot, displayname: '', avatar: '' } },
  database: { type: 'sqlite3-fk-wal', uri: `file:${at.data}/bridge.db?_txlock=immediate` },
  bridge: {
    command_prefix: door.prefix, personal_filtering_spaces: false,
    // Обратно эту настройку мост не принимает.
    split_portals: true,
    deduplicate_matrix_messages: true,
    // При нуле одна ошибка в группе останавливает приём всех сообщений.
    portal_event_buffer: 64,
    send_reconnect_wait: '30s', unknown_error_auto_reconnect: '1m', bridge_status_notices: 'none', bridge_mute: false,
    phone_numbers_in_profile: true,
    // Имя и снимок собеседника лежат в его профиле. Повторять их в описании чата незачем: имена из старых чатов CRM не хранит.
    private_chat_portal_meta: false,
    portal_create_filter: { mode: 'deny', list: [...(BRIDGE_NEVER[door.net] ?? []), ...(needs?.deny ?? []).map((d) => (d.receiver === null ? d.chat : { id: d.chat, receiver: d.receiver }))] },
    permissions: { 'crm.local': 'user', '@admin:crm.local': 'admin' },
  },
  matrix: { message_status_events: false, message_error_notices: false, federate_rooms: false, ghost_extra_profile_info: true, sync_direct_chat_list: false },
  provisioning: { shared_secret: door.shared, allow_matrix_auth: false },
  double_puppet: { secrets: { 'crm.local': `as_token:${door.asToken}` } },
  backfill: configOf(door.net).backfill,
  encryption: { allow: false },
  // Журнал уходит только в присмотр (bridge-run.ts): в нём телефоны и имена.
  logging: { min_level: tellsRequests(door.net) ? 'debug' : 'info', writers: [{ type: 'stdout', format: 'json' }] },
});

/** Файл run.json: что и как запускает присмотр. Собирается вместе с настройкой перед каждым запуском. */
export interface BridgeRun {
  version: string;
  /** Программа и, если нужно, чем её открыть. */
  program: string[];
  config: string;
  data: string;
  bridge: string;
  crm: string;
  pulse: string;
  /** Сколько миллисекунд ждать CRM и как часто проверять. */
  patience: number;
  every: number;
  /** Сколько последних отметок о «Запросах» держать в пульсе. Нет числа: мост этой сети о них не рассказывает, и в пульсе этого поля нет. */
  requests?: number;
}
/** Мост закончился с этим кодом: настройка или база ему не подходят, и новый запуск ничего не изменит. 15 и 18: базу эта версия не читает. */
export const FINAL = [10, 11, 15, 17, 18, 31, 32];
export const BASE_CODES = [15, 18];
/** Последние падения: файл falls.json в папке моста. */
export interface Fall {
  at: string;
  code: number;
}

// ——— Ubuntu ———

/** Экземпляр службы: main-wa. В имени копии дефиса не бывает, поэтому разобрать его можно однозначно. */
export const bridgeName = (site: string, net: BridgeNet): string => `${site}-${net}`;
export const bridgeUser = (site: string, net: BridgeNet): string => `crmb_${bridgeName(site, net)}`;
export const bridgeUnit = (site: string, net: BridgeNet | '*'): string => `crm-bridge@${site}-${net}.service`;
/** Серверы имён из resolv.conf. Внутренняя сеть мосту закрыта, а имена он узнавать должен. */
export const dnsOf = (text: string): string[] => [...text.matchAll(/^\s*nameserver\s+(\S+)/gm)].map((m) => m[1].split('%')[0]).filter((x) => isIP(x));
/** То, чего шаблон службы не знает: чей это мост и какую папку CRM ему видно. */
export const siteConf = (site: string, net: BridgeNet, dns: string[]): string => `# ${tr('Собран командой crm. Правки здесь не сохранятся.')}
[Unit]
After=crm@${site}.service

[Service]
Group=${userOf(site)}
BindReadOnlyPaths=${VAR}/${site}/data/bridge/${net}:/run/crm-hs
${dns.length ? `IPAddressAllow=${dns.join(' ')}\n` : ''}`;

// ——— Рядом с программой ———

/** Лицензия просит показать, что это за программа, чья она и где её исходники. Рядом же лежит и текст лицензии. */
export const sourceText = (net: BridgeNet, r: BridgeRelease, f: BridgeFile): string => `${BRIDGES[net].program} ${r.version}

${tr('Отдельная программа, в CRM она не входит и не изменена. Авторы не связаны ни с CRM, ни с сервисом, к которому она подключает.')}

${tr('Авторы: {url}', { url: BRIDGES[net].home })}
${tr('Исходный код этой версии: {url}', { url: r.source })}
${tr('Лицензия: {name}, текст в файле LICENSE', { name: BRIDGE_LICENSE.name })}
${tr('Откуда скачана: {url}', { url: f.url })}
SHA-256: ${f.sha256}
`;
