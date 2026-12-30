// Что вернула страница или кнопка модуля. Ответ писал посторонний код, поэтому на экран попадает только разобранное здесь.
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PageAnswer, PluginPanel } from '@crm/shared/plugin';
import { bad } from '../../core/errors.ts';
import { inputError } from '../../core/operations.ts';

const text = (max: number) => z.union([z.string(), z.number()]).transform((x) => String(x).slice(0, max));
/** Только страницы самой CRM: чужой адрес под видом кнопки CRM увёл бы человека на поддельный вход. */
const path = z.string().max(500).regex(/^\/(?![/\\])[^\\\s]*$/, 'Адрес внутри CRM начинается с одной косой черты: /bases/…');
const fn = z.string().max(60);
const data = z.json().optional();
const tone = z.enum(['good', 'bad', 'warn']).optional();
const button = z.object({ label: text(60), run: fn, data, confirm: text(300).optional(), main: z.boolean().optional() });
const cell = z.union([z.string().transform((x) => x.slice(0, 2000)), z.number(), z.boolean(), z.null()]);
const key = z.string().regex(/^[\w-]{1,60}$/);
const block = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: text(20_000) }),
  z.object({ kind: z.literal('numbers'), items: z.array(z.object({ label: text(100), value: z.union([z.number(), z.string().max(100)]), hint: text(200).optional(), tone })).max(24) }),
  z.object({
    kind: z.literal('table'), title: text(200).optional(), columns: z.array(z.object({ id: key, name: text(100), type: z.enum(['text', 'number', 'date']).optional() })).min(1).max(20),
    rows: z.array(z.object({ cells: z.record(key, cell), link: path.optional(), tone, buttons: z.array(button).max(4).optional() })).max(500), empty: text(300).optional(),
  }),
  z.object({
    kind: z.literal('form'), title: text(200).optional(), button: text(60), run: fn, data, values: z.record(key, z.json()).optional(),
    fields: z.array(z.object({
      id: key, name: text(120), required: z.boolean().optional(), hint: text(300).optional(), options: z.array(z.object({ id: z.string().min(1).max(60), label: text(200) })).max(300).optional(),
      type: z.enum(['text', 'long', 'number', 'money', 'date', 'datetime', 'bool', 'list', 'multi', 'phone', 'email', 'url', 'user', 'team']),
    })).min(1).max(40),
  }),
  z.object({ kind: z.literal('buttons'), items: z.array(button).min(1).max(12) }),
]);
const answer = z.object({ blocks: z.array(block).max(30).optional(), message: text(500).optional(), set: z.record(z.string().max(200), z.json()).optional(), open: path.optional() });

/** panel: чьи функции можно назвать в кнопках. Нет значения: ответ кнопки, у неё своих кнопок нет. */
export function readAnswer(value: Json, panel?: PluginPanel): PageAnswer {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const r = answer.safeParse(value, { error: inputError });
  if (!r.success) throw bad(tr('Модуль вернул страницу с ошибкой: {text}', { text: r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${tr(i.message)}`).join('; ') }));
  const { blocks, ...rest } = r.data;
  if (!panel) return rest as PageAnswer;
  for (const b of blocks ?? []) {
    const named = b.kind === 'form' ? [b.run] : b.kind === 'buttons' ? b.items.map((x) => x.run) : b.kind === 'table' ? b.rows.flatMap((x) => (x.buttons ?? []).map((y) => y.run)) : [];
    const strange = named.find((x) => !panel.actions.includes(x));
    if (strange) throw bad(tr('Модуль вернул страницу с ошибкой: функции «{name}» нет в actions', { name: strange }));
  }
  return r.data as PageAnswer;
}
