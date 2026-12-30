// Веб-хуки в документе настройки. Секретов в нём нет: в новой системе веб-хук получает свой. Ключи доступа сюда не входят: они принадлежат людям.
import { z } from 'zod';
import { HIDDEN } from '@crm/shared/config/doc';
import { isDyn, isGroup, SYSTEM_FIELDS, type FieldDef, type Filter, type Json } from '@crm/shared/fields';
import { later, mark, tr } from '@crm/shared/i18n';
import { HOOK_EVENT_IDS, HOOK_EVENTS } from '@crm/shared/operations';
import { bad } from '../../core/errors.ts';
import { loadFields } from '../../core/rows.ts';
import { filterSchema } from '../bases/common.ts';
import { redact, typed, type Side } from '../config/def-map.ts';
import { collection } from '../config/describe.ts';
import { registerConfigPart, type ApplyContext } from '../config/registry.ts';
import type { HookRow } from './hooks.ts';

const hook = z.object({
  name: z.string().trim().min(1).max(100).describe('Название'),
  url: z.string().min(1).max(2000).describe(later(() => tr('Адрес получателя. Ключи доступа в адресе заменены на {HIDDEN}', { HIDDEN }))),
  events: z.array(z.enum(HOOK_EVENT_IDS)).min(1).describe(later(() => tr('События. {list}', { list: Object.entries(HOOK_EVENTS).map(([k, v]) => `${k}: ${tr(v.name).toLowerCase()}`).join(', ') }))),
  bases: z.array(z.string()).nullable().default(null).describe('Базы. Адреса, например bases.orders; null: все'),
  processes: z.array(z.string()).nullable().default(null).describe('Процессы. Адреса, например processes.sale; null: все'),
  filter: filterSchema.nullable().default(null).describe('Условие на строку. Только когда выбрана одна база; поля называются их ключами'),
  details: z.boolean().default(false).describe('Подробности. Добавлять номер, название, состояние, имена и текст сообщения; без них уходят только id, вид события и ссылка'),
  fields: z.array(z.string()).default([]).describe('Поля, значения которых уходят получателю. Ключи полей выбранной базы или id полей формы процесса; только когда база или процесс один'),
  personal: z.boolean().default(false).describe('Личные поля. Разрешить отправлять выбранные поля с личными данными'),
  active: z.boolean().default(true).describe('Включён'),
});
type Hook = z.infer<typeof hook>;

function mapFilter(f: Filter, fields: FieldDef[], side: Side, turn: (id: string) => string, object: (part: string, v: string) => string | null): Filter {
  return {
    ...f,
    items: f.items.map((x) => {
      if (isGroup(x)) return mapFilter(x, fields, side, turn, object);
      const id = side === 'doc' ? x.field : turn(x.field);
      const def = [...SYSTEM_FIELDS, ...fields].find((y) => y.id === id);
      return { ...x, field: turn(x.field), ...(x.value === undefined || isDyn(x.value) || !def ? {} : { value: typed(def, x.value as Json, side, object) }) };
    }),
  };
}

async function inSystem(ctx: ApplyContext<Record<string, Hook>>, h: Hook, old: HookRow | undefined) {
  const bases = h.bases?.map((b) => ctx.id(b)) ?? null;
  const [base] = bases?.length === 1 ? bases : [];
  const turn = (key: string) => (base && !key.startsWith('@') && ctx.names.byKey(`bases/${base}/fields`, key)?.id) || key;
  const url = h.url.includes(HIDDEN) && old && redact(old.url) === h.url ? old.url : h.url;
  if (url.includes(HIDDEN)) throw bad(tr('Веб-хук «{name}»: в адресе был ключ доступа, в документ он не входит. Впишите адрес целиком вместо {HIDDEN}', { name: h.name, HIDDEN }));
  let filter = h.filter && base ? mapFilter(h.filter as Filter, await loadFields(ctx.tx, base), 'system', turn, (_, ref) => ctx.id(ref)) : (h.filter as Filter | null);
  if (JSON.stringify(filter)?.includes(HIDDEN)) {
    // Без условия получатель увидел бы больше, чем задумано, поэтому такой веб-хук не создаётся молча.
    if (!old || JSON.stringify(filter!.items.map((x) => ('field' in x ? x.field : ''))) !== JSON.stringify(old.filter?.items.map((x) => ('field' in x ? x.field : '')))) throw bad(tr('Веб-хук «{name}»: в условии выбран сотрудник или строка, в документ они не входят. Уберите это условие или настройте веб-хук руками', { name: h.name }));
    filter = old.filter;
  }
  return { name: h.name, url, events: h.events, bases, processes: h.processes?.map((p) => ctx.id(p)) ?? null, filter, details: h.details, fields: h.fields.map(turn), personal: h.personal, active: h.active };
}

registerConfigPart(
  collection<Hook>({
    tables: ['webhooks'], key: 'webhooks', title: mark('Веб-хуки'), one: mark('Веб-хук'), cap: 'settings', outside: true, needs: ['bases', 'processes'], watch: ['/webhooks'], whole: ['filter'],
    about: mark('Куда система сообщает о событиях: создана строка, закончилась заявка, пришло сообщение. Секрет для проверки подписи в документ не входит, после переноса его создают заново.'),
    item: hook,
    objects: async (db) => (await db`select id, name, archived_at from webhooks order by created_at, name`).map((h) => ({ id: h.id, name: h.name, archived: !!h.archived_at })),
    async read({ db, names, ref }) {
      const out = new Map<string, Hook>();
      for (const h of await db<HookRow[]>`select * from webhooks where archived_at is null`) {
        const [base] = h.base_ids?.length === 1 ? h.base_ids : [];
        const turn = (id: string) => (base && !id.startsWith('@') ? (names.key(`bases/${base}/fields`, id) ?? id) : id);
        const list = (part: string, ids: string[] | null) => ids?.map((id) => ref(part, id)).filter((x) => x !== null).sort() ?? null;
        out.set(h.id, {
          name: h.name, url: redact(h.url), events: h.events, bases: list('bases', h.base_ids), processes: list('processes', h.process_ids), filter: (h.filter && base ? mapFilter(h.filter, await loadFields(db, base), 'doc', turn, ref) : h.filter) as Hook['filter'],
          details: h.details, fields: h.fields.map(turn), personal: h.personal, active: h.active,
        });
      }
      return out;
    },
    create: async (ctx, h) => {
      const made = await ctx.call('POST', '/webhooks', await inSystem(ctx, h, undefined));
      ctx.warn('note', tr('Веб-хук «{name}» {value}Секрет для проверки подписи создайте кнопкой «Сменить секрет»', { name: h.name, value: h.active ? tr('начнёт отправлять события на указанный адрес. ') : '' }));
      return made.id;
    },
    update: async (ctx, id, h) => {
      const [old] = await ctx.tx<HookRow[]>`select * from webhooks where id = ${id}`;
      await ctx.call('PATCH', `/webhooks/${id}`, await inSystem(ctx, h, old));
    },
    archive: (ctx, id) => ctx.call('DELETE', `/webhooks/${id}`),
    restore: async (ctx, id) => {
      await ctx.call('POST', `/webhooks/${id}/restore`);
    },
  }),
);
