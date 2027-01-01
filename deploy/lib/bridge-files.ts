// Тексты файлов для моста: его настройка, дополнение к службе systemd, описание рядом с программой. Только сборка, как в files.ts: ничего не читает и не запускает.
import { isIP } from 'node:net';
import { tr } from '@crm/shared/i18n';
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
  },
};
/** Сети, для которых эта версия умеет собрать настройку. Остальные в типах названы заранее. */
export const READY_NETS = Object.keys(CONFIGS) as readonly BridgeNet[];
const configOf = (net: BridgeNet): NetConfig => {
  const own = CONFIGS[net];
  if (!own) throw new Error(`Настройки для моста ${net} нет`);
  return own;
};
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
    portal_create_filter: { mode: 'deny', list: [...(BRIDGE_NEVER[door.net] ?? []), ...(needs?.deny ?? []).map((d) => (d.receiver === null ? d.chat : { id: d.chat, receiver: d.receiver }))] },
    permissions: { 'crm.local': 'user', '@admin:crm.local': 'admin' },
  },
  matrix: { message_status_events: false, message_error_notices: false, federate_rooms: false, ghost_extra_profile_info: true, sync_direct_chat_list: false },
  provisioning: { shared_secret: door.shared, allow_matrix_auth: false },
  double_puppet: { secrets: { 'crm.local': `as_token:${door.asToken}` } },
  backfill: configOf(door.net).backfill,
  encryption: { allow: false },
  // Журнал уходит только в присмотр (bridge-run.ts): в нём телефоны и имена.
  logging: { min_level: 'info', writers: [{ type: 'stdout', format: 'json' }] },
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
