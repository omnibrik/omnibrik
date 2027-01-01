// Одобренные шаблоны WhatsApp. Пишут и одобряют их у Meta, CRM берёт готовый список, показывает выбор и вставляет значения.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components
import { tr } from '@crm/shared/i18n';
import { placeLabel, type MessageTemplate } from '@crm/shared/talk';
import type { Account } from '../../core/accounts.ts';
import type { Db, Sql } from '../../db.ts';
import { graphAll } from './graph.ts';

interface Component {
  type: string;
  format?: string;
  text?: string;
  example?: { body_text?: string[][]; header_text?: string[]; body_text_named_params?: { param_name: string; example: string }[]; header_text_named_params?: { param_name: string; example: string }[] };
  buttons?: { type: string; text: string; url?: string; phone_number?: string }[];
}
export interface MetaTemplate {
  name: string;
  language: string;
  status: string;
  category: string;
  parameter_format?: string;
  components: Component[];
}
/** Куда вставить значение: в заголовок, в текст, в ссылку кнопки. name только у именованных подстановок. */
export interface Slot {
  where: 'header' | 'body' | 'button';
  name?: string;
  index?: number;
}
const PLACE = /\{\{\s*([\w]+)\s*\}\}/g;
/** Кнопки, которым при отправке ничего не нужно, и ссылка, в конец которой можно вписать значение. */
const BUTTONS = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'REQUEST_CONTACT_INFO'];

/** null: шаблон с картинкой, каруселью или кодом. Их CRM пока не отправляет. */
export function readTemplate(t: MetaTemplate): { view: MessageTemplate; slots: Slot[] } | null {
  if (t.status !== 'APPROVED' || t.category === 'AUTHENTICATION') return null;
  const parts = t.components.map((c) => ({ ...c, type: c.type.toUpperCase() }));
  if (parts.some((c) => !['HEADER', 'BODY', 'FOOTER', 'BUTTONS'].includes(c.type) || (c.type === 'HEADER' && (c.format ?? 'TEXT').toUpperCase() !== 'TEXT') || c.buttons?.some((b) => !BUTTONS.includes(b.type.toUpperCase())))) return null;
  const named = t.parameter_format?.toUpperCase() === 'NAMED';
  const slots: Slot[] = [];
  /** Запасное название места, если вокруг него в тексте ничего нет. */
  const spare: string[] = [];
  const examples: string[] = [];
  const buttons: NonNullable<MessageTemplate['buttons']> = [];
  const add = (slot: Slot, title: string, example = ''): string => {
    slots.push(slot);
    spare.push(title);
    examples.push(example.slice(0, 200));
    return `{{${slots.length}}}`;
  };
  const titled = (id: string) => (named ? id.replaceAll('_', ' ') : tr('Значение {n}', { n: id }));
  const fill = (c: Component, where: 'header' | 'body') => {
    const seen = new Map<string, string>();
    return (c.text ?? '').replace(PLACE, (_, id: string) => {
      const example = named ? (where === 'body' ? c.example?.body_text_named_params : c.example?.header_text_named_params)?.find((x) => x.param_name === id)?.example : (where === 'body' ? c.example?.body_text?.[0] : c.example?.header_text)?.[Number(id) - 1];
      // Одно и то же место встречается в тексте дважды, а значение у Meta одно.
      const place = seen.get(id) ?? add({ where, ...(named ? { name: id } : {}) }, titled(id), example);
      seen.set(id, place);
      return place;
    });
  };
  const lines: string[] = [];
  for (const type of ['HEADER', 'BODY', 'FOOTER', 'BUTTONS']) {
    const c = parts.find((x) => x.type === type);
    if (!c) continue;
    if (type === 'HEADER' || type === 'BODY') lines.push(fill(c, type.toLowerCase() as 'header' | 'body'));
    else if (type === 'FOOTER') lines.push(c.text ?? '');
    else {
      lines.push((c.buttons ?? []).map((b, index) => {
        const place = b.url && /\{\{/.test(b.url) ? add({ where: 'button', index }, tr('Конец ссылки у кнопки «{name}»', { name: b.text })) : '';
        const to = b.url ? b.url.replace(PLACE, place) : b.phone_number;
        buttons.push({ text: b.text, ...(to ? { to } : {}) });
        return `[${b.text}]${to ? ` ${to}` : ''}`;
      }).join('\n'));
    }
  }
  const text = lines.filter(Boolean).join('\n\n');
  // Номер места ничего не говорит, а соседние слова сразу показывают, что вписать.
  const fields = spare.map((title, i) => (slots[i].where === 'button' ? title : placeLabel(text, i + 1) || title));
  return { view: { id: `${t.name}:${t.language}`, name: t.name.replaceAll('_', ' '), lang: t.language, text, fields, examples, buttons }, slots };
}
/** Для Meta: значения по своим местам. Подстановка это всегда одна строка. */
export function componentsOf(slots: Slot[], values: string[]): Record<string, unknown>[] {
  const given = slots.map((s, i) => ({ s, param: { type: 'text', text: (values[i] ?? '').replace(/\s+/g, ' ').trim(), ...(s.name ? { parameter_name: s.name } : {}) } }));
  const of = (where: 'header' | 'body') => given.filter((x) => x.s.where === where).map((x) => x.param);
  const [header, body] = [of('header'), of('body')];
  return [
    ...(header.length ? [{ type: 'header', parameters: header }] : []), ...(body.length ? [{ type: 'body', parameters: body }] : []),
    ...given.filter((x) => x.s.where === 'button').map((x) => ({ type: 'button', sub_type: 'url', index: String(x.s.index), parameters: [x.param] })),
  ];
}

/** Обновляет список. Возвращает, сколько подошло и сколько всего одобрено. */
export async function syncTemplates(sql: Sql, a: Account, token: string): Promise<{ fit: number; all: number }> {
  const list = (await graphAll<MetaTemplate>(`${a.data.wabaId}/message_templates`, { token, query: { fields: 'name,language,status,category,parameter_format,components', limit: '200' } })).filter((t) => t.status === 'APPROVED');
  const rows = list.flatMap((t) => {
    const r = readTemplate(t);
    return r ? [{ account_id: a.id, id: r.view.id, name: r.view.name, lang: r.view.lang, text: r.view.text, fields: sql.json(r.view.fields), examples: sql.json(r.view.examples ?? []), buttons: sql.json(r.view.buttons ?? []), slots: sql.json(r.slots as never) }] : [];
  });
  await sql.begin(async (tx) => {
    await tx`delete from whatsapp_templates where account_id = ${a.id}`;
    for (let i = 0; i < rows.length; i += 200) await tx`insert into whatsapp_templates ${tx(rows.slice(i, i + 200))} on conflict do nothing`;
  });
  return { fit: rows.length, all: list.length };
}
export const templatesOf = async (db: Db, account: string): Promise<MessageTemplate[]> =>
  (await db<MessageTemplate[]>`select id, name, lang, text, fields, examples, buttons from whatsapp_templates where account_id::text = ${account} order by name, lang`).map((t) => ({ ...t }));
export const templateOf = async (db: Db, account: string, id: string): Promise<{ name: string; slots: Slot[] } | null> => (await db<{ id: string; slots: Slot[] }[]>`select id, slots from whatsapp_templates where account_id::text = ${account} and id = ${id}`).map((t) => ({ name: t.id.slice(0, t.id.lastIndexOf(':')), slots: t.slots }))[0] ?? null;
