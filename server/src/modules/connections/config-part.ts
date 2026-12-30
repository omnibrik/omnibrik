// Подключённые сервисы и ИИ в документе настройки. Ключей и входов в нём нет, разрешений на личные данные тоже: их даёт администратор каждой системы сам.
import { z } from 'zod';
import { DEFAULT_MODEL } from '@crm/shared/ai';
import { HIDDEN } from '@crm/shared/config/doc';
import { later, mark, tr } from '@crm/shared/i18n';
import { bad } from '../../core/errors.ts';
import { redact } from '../config/def-map.ts';
import { collection, describeProps } from '../config/describe.ts';
import { registerConfigPart } from '../config/registry.ts';
import { loadAi } from './ai.ts';
import { allowedTools, allowFromDoc } from './store.ts';

const service = z.object({
  name: z.string().trim().min(1).max(80).describe('Название'),
  about: z.string().max(500).default('').describe('Зачем подключён'),
  url: z.string().min(1).max(2000).describe(later(() => tr('Адрес сервера MCP. Начинается с https://. Ключи доступа в адресе заменены на {HIDDEN}', { HIDDEN }))),
  auth: z.enum(['none', 'key', 'oauth']).describe('Как входить. none: без входа, key: по ключу, oauth: через страницу сервиса. Сам ключ впишет человек'),
  header: z.string().default('Authorization').describe('Заголовок для ключа. Обычно Authorization'),
  clientId: z.string().max(500).default('').describe('Номер программы. Нужен, только если сервис не регистрирует программы сам'),
  tools: z.array(z.object({
    name: z.string().min(1).max(200).describe('Имя инструмента. Как его назвал сервис'), changes: z.boolean().default(true).describe('Меняет данные'), destroys: z.boolean().default(false).describe('Может удалять данные'),
  })).default([]).describe('Разрешённые инструменты. Остальные в процессах недоступны. Инструмент, который окажется опаснее, чем здесь написано, не заработает без решения человека'),
});
type Service = z.infer<typeof service>;
const inSystem = (s: Service, old?: string) => {
  const url = s.url.includes(HIDDEN) && old && redact(old) === s.url ? old : s.url;
  if (url.includes(HIDDEN)) throw bad(tr('Сервис «{name}»: в адресе был ключ доступа, в документ он не входит. Впишите адрес целиком вместо {HIDDEN}', { name: s.name, HIDDEN }));
  return { name: s.name, about: s.about, url, auth: s.auth, header: s.header, clientId: s.clientId };
};

registerConfigPart(
  collection<Service>({
    tables: ['connections'], key: 'connections', title: mark('Подключённые сервисы'), one: mark('Сервис'), cap: 'settings', outside: true, watch: ['/connections'], whole: ['tools'],
    about: mark('Серверы MCP, которыми пользуются шаги «Инструмент сервиса». Ключи и входы в документ не входят: после переноса человек вписывает ключ или входит в сервис и нажимает «Проверить».'),
    item: service,
    objects: async (db) => (await db`select id, name, archived_at from connections order by created_at, name`).map((c) => ({ id: c.id, name: c.name, archived: !!c.archived_at })),
    async read({ db }) {
      const out = new Map<string, Service>();
      for (const c of await db`select * from connections where archived_at is null`) {
        out.set(c.id, { name: c.name, about: c.about, url: redact(c.url), auth: c.auth, header: c.header, clientId: c.client_id, tools: await allowedTools(db, c.id) });
      }
      return out;
    },
    async create(ctx, s) {
      const { id } = await ctx.call('POST', '/connections', inSystem(s));
      await allowFromDoc(ctx.tx, id, s.tools);
      ctx.warn('note', s.auth === 'oauth' ? tr('Сервис «{name}»: войдите в него в «Настройках», «Сервисы»', { name: s.name }) : s.auth === 'key' ? tr('Сервис «{name}»: впишите ключ и нажмите «Проверить» в «Настройках», «Сервисы»', { name: s.name }) : tr('Сервис «{name}»: нажмите «Проверить» в «Настройках», «Сервисы»', { name: s.name }));
      return id;
    },
    async update(ctx, id, s) {
      const [old] = await ctx.tx<{ url: string; auth: string }[]>`select url, auth from connections where id = ${id}`;
      const next = inSystem(s, old.url);
      const moved = !URL.canParse(next.url) || new URL(next.url).origin !== new URL(old.url).origin;
      await ctx.call('PATCH', `/connections/${id}`, { ...next, ...(moved && next.auth === 'key' ? { key: '' } : {}) });
      if (moved && next.auth !== 'none') ctx.warn('note', next.auth === 'key' ? tr('Сервис «{name}» переехал: впишите ключ заново', { name: s.name }) : tr('Сервис «{name}» переехал: войдите в него заново', { name: s.name }));
      await allowFromDoc(ctx.tx, id, s.tools);
    },
    archive: (ctx, id) => ctx.call('DELETE', `/connections/${id}`),
    async restore(ctx, id) {
      await ctx.call('POST', `/connections/${id}/restore`);
    },
  }),
);

const ai = z.object({
  enabled: z.boolean().default(false).describe('Включён ли ИИ внутри CRM. false: шага «ИИ» нет в конструкторе, поставщику ничего не уходит, а в опубликованных процессах поля на этом шаге заполняет сотрудник. На подключение ИИ-агентов и на инструменты чужих сервисов не влияет'),
  provider: z.enum(['claude', 'other']).default('claude').describe('Поставщик. claude: Anthropic; other: свой адрес, совместимый с OpenAI, в том числе модель на своём сервере'),
  url: z.string().max(2000).default('').describe('Адрес. Только для other, обычно заканчивается на /v1. Адрес внутренней сети разрешает файл настроек сервера, CRM_INNER_HOSTS'),
  model: z.string().trim().min(1).max(200).default(DEFAULT_MODEL).describe('Модель'),
  limit: z.number().min(1).max(1_000_000).nullable().default(null).describe('Предел расхода в месяц. В долларах; null: без предела'),
  priceIn: z.number().min(0).max(10_000).nullable().default(null).describe('Цена входа. Долларов за миллион токенов; null: по списку. Для незнакомой модели нужна, если есть предел'),
  priceOut: z.number().min(0).max(10_000).nullable().default(null).describe('Цена ответа. Долларов за миллион токенов; null: по списку'),
});
registerConfigPart<z.infer<typeof ai>>({
  tables: ['ai_settings'], key: 'ai', title: mark('Поставщик ИИ'), single: true, cap: 'settings', outside: true, watch: ['/ai'],
  about: mark('Включён ли ИИ внутри CRM, кто отвечает за шаги «ИИ» в процессах и сколько на это можно тратить. Ключ в документ не входит, его вписывает человек.'),
  schema: ai,
  async read({ db }) {
    const { enabled, provider, url, model, limit, priceIn, priceOut } = await loadAi(db);
    return { enabled, provider, url: redact(url), model, limit, priceIn, priceOut };
  },
  diff({ before, after, name }) {
    const lines = describeProps(ai.shape, before, after, name);
    return lines.length ? [{ part: 'ai', path: 'ai', kind: 'change', title: tr('Поставщик ИИ'), lines }] : [];
  },
  async apply(ctx) {
    const old = await loadAi(ctx.tx);
    const next = { ...ctx.after, url: ctx.after.url.includes(HIDDEN) && redact(old.url) === ctx.after.url ? old.url : ctx.after.url };
    if (next.url.includes(HIDDEN)) throw bad(tr('Поставщик ИИ: в адресе был ключ доступа, в документ он не входит. Впишите адрес целиком вместо {HIDDEN}', { HIDDEN }));
    const moved = old.provider !== next.provider || (next.provider === 'other' && (!URL.canParse(old.url) || !URL.canParse(next.url) || new URL(old.url).origin !== new URL(next.url).origin));
    await ctx.call('PUT', '/ai', { ...next, ...(moved ? { key: '' } : {}) });
    if (next.enabled && (moved || !old.hasKey)) ctx.warn('note', tr('Поставщик ИИ: впишите ключ в «Настройках», «ИИ», без него процессы с шагом «ИИ» не опубликовать'));
  },
});
