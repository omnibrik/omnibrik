// Сообщения других сервисов для ИИ-агента и программ: пробное сообщение с подсказками, журнал и повтор.
import { z } from 'zod';
import type { HookEntry, HookPreview } from '@crm/shared/builder';
import { suggestOnce, suggestTakes, type HookLeaf } from '@crm/shared/hook';
import { mark, tr } from '@crm/shared/i18n';
import { registerOperation, type OperationContext } from '../../../core/operations.ts';
import { choose, time, type Named } from '../../api/names.ts';
import { hookProcess, listLog, openLog, readView, type HookProcess } from './sample.ts';

const processInput = z.string().min(1).max(200).describe('Процесс: название или id');
const leaf = z.object({
  path: z.string().describe('Путь для start.take'), kind: z.string().describe('Вид: text, number, bool, phone, email, url, date, list список значений, rows список объектов, empty пусто'),
  example: z.string().nullable().describe('Пример значения. null: оно закрыто'), n: z.number().optional().describe('Сколько элементов в списке'),
});
const shown = (list: HookLeaf[]) => list.map((l) => ({ path: l.path, kind: l.kind, example: l.shut ? null : l.text, ...(l.n === undefined ? {} : { n: l.n }) }));
const find = async (ctx: OperationContext, name: string): Promise<string> => choose(await ctx.sql<Named[]>`select id, name from processes where archived_at is null order by name`, name, tr('Процесса «{name}» нет', { name })).id;
/** Менять процесс можно правами владельца ключа, а значения из сообщений видны, только если ключу открыты заявки этого процесса. */
async function load(ctx: OperationContext, id: string): Promise<HookProcess> {
  await ctx.whole('GET', `/processes/${id}/hook`);
  return hookProcess(ctx.sql, ctx.caller.user, id);
}

registerOperation({
  id: 'processes.sample', title: mark('Пробное сообщение сервиса'),
  about: mark('Для процесса со стартом «Из другого сервиса»: показывает, что присылает сервис, путями и примерами, подсказывает, что в какое поле положить, и проверяет настройку start из черновика. wait: true ждёт одно сообщение полчаса, example вставляет пример текстом. Пути отсюда пишут в start.take.'),
  scope: 'system', kind: 'write', words: mark('поймать вебхук пример json разобрать сопоставить поля webhook payload mapping sample'),
  input: z.object({
    process: processInput, wait: z.boolean().optional().describe('true: ждать первое сообщение, адрес даёт processes.link. false: не ждать'),
    example: z.string().min(1).max(1_000_000).optional().describe('Пример сообщения: JSON или a=1&b=2'), clear: z.boolean().optional().describe('true: убрать пробное сообщение'),
  }), example: { process: 'Заказ с сайта', example: '{"order":{"id":7,"total":"99.90"},"customer":{"phone":"+12025550123"}}' },
  output: z.object({
    waits: time.nullable().describe('До какого времени CRM ждёт сообщение. null: не ждёт'), at: time.nullable().describe('Когда пришло или вставлено пробное сообщение. null: его нет'),
    values: z.array(leaf).describe('Что в сообщении'), suggest: z.array(z.object({ field: z.string().describe('id поля формы'), name: z.string().describe('Название поля'), path: z.string().describe('Путь') })).describe('Что подходит полям, которые ещё не заполняются'),
    once: z.string().nullable().describe('Какой путь похож на номер сообщения: для start.once'),
    result: z.object({ count: z.number().describe('Сколько заявок начнётся'), why: z.string().nullable().describe('Почему сообщение не подойдёт'), note: z.string().nullable().describe('На что обратить внимание: например, номера для защиты от повторов в сообщении нет'), fields: z.array(z.object({ field: z.string().describe('id поля формы'), text: z.string().describe('Что в нём окажется'), error: z.string().optional().describe('Почему не прочитано') })).describe('Поля заявки') }).nullable().describe('Что получится с настройкой из черновика'),
  }), trace: (_out, q) => ({ wait: q.wait ?? null, example: !!q.example }),
  run: async (q, ctx) => {
    const id = await find(ctx, q.process);
    if (q.clear) await ctx.whole('DELETE', `/processes/${id}/hook/sample`);
    if (q.example !== undefined) await ctx.whole('PUT', `/processes/${id}/hook/sample`, { text: q.example });
    if (q.wait !== undefined) await ctx.whole('POST', `/processes/${id}/hook/wait`, { on: q.wait });
    const p = await load(ctx, id);
    const v = await readView(ctx.sql, ctx.user, p);
    const start = p.draft.start.kind === 'webhook' ? p.draft.start : null;
    const leaves = v.sample?.leaves ?? [];
    if (v.sample?.open) ctx.foreign();
    const result = v.sample && start ? await ctx.whole<HookPreview>('POST', `/processes/${id}/hook/try`, {}) : null;
    return {
      waits: v.waits, at: v.sample?.at ?? null, values: shown(leaves), once: suggestOnce(leaves),
      suggest: suggestTakes(p.draft.form, leaves, start?.take ?? []).map((t) => ({ field: t.field, name: p.draft.form.find((f) => f.id === t.field)?.name ?? '', path: t.path })),
      result: result && { count: result.count, why: result.why, note: result.note, fields: result.fields.map((f) => ({ field: f.id, text: v.sample?.open ? f.text : f.text && '•••', ...(f.error ? { error: f.error } : {}) })) },
    };
  },
});

const entry = z.object({
  id: z.number().describe('Номер записи'), at: time.describe('Когда пришло'), state: z.string().describe('taken принято, skipped пропущено по условию, repeat повтор, failed не принято, refused отправитель не проверен'),
  why: z.string().nullable().describe('Почему'), detail: z.string().nullable().describe('Подробности'), partly: z.boolean().describe('Заявка началась, но не все значения в неё попали: какие, сказано в why'), times: z.number().describe('Сколько раз приходило'), requests: z.array(z.object({ id: z.string().describe('id заявки'), no: z.number().describe('Номер') })).describe('Заявки'), kept: z.boolean().describe('Сообщение хранится'),
});
const row = (e: HookEntry) => ({ id: e.id, at: e.at, state: e.state, why: e.why, detail: e.detail, partly: e.partly, times: e.times, requests: e.requests, kept: e.kept });
registerOperation({
  id: 'processes.messages', title: mark('Журнал сообщений сервиса'), about: mark('Последние сообщения, которые другой сервис прислал процессу: принято, пропущено или отвергнуто и почему. id показывает одно сообщение путями и значениями.'), scope: 'system', kind: 'read',
  words: mark('почему не создалась заявка вебхук не пришёл журнал приём webhook log incoming'),
  input: z.object({ process: processInput, id: z.number().int().positive().optional().describe('Показать это сообщение целиком'), state: z.enum(['taken', 'partly', 'skipped', 'repeat', 'failed', 'refused']).optional().describe('Только такие. partly: принято, но не всё взято'), before: z.number().int().positive().optional().describe('Записи раньше этой') }), example: { process: 'Заказ с сайта', state: 'failed' },
  output: z.object({ items: z.array(entry).describe('Записи, свежие сверху'), more: z.boolean().describe('Есть ещё'), values: z.array(leaf).describe('Что в сообщении, если назван id'), raw: z.string().nullable().describe('Начало сообщения как есть, если оно не разобралось. Повторять такое бесполезно: исправить его может только сам сервис') }),
  run: async (q, ctx) => {
    const p = await load(ctx, await find(ctx, q.process));
    if (q.id) {
      const e = await openLog(ctx.sql, ctx.user, p, q.id);
      if (e.open) ctx.foreign();
      return { items: [row(e)], more: false, values: shown(e.leaves), raw: e.raw };
    }
    const r = await listLog(ctx.sql, ctx.user, p, { before: q.before, state: q.state });
    if (r.items.some((e) => e.detail)) ctx.foreign();
    return { items: r.items.map(row), more: r.more, values: [], raw: null };
  },
});
registerOperation({
  id: 'processes.messages.retry', title: mark('Разобрать сообщение сервиса ещё раз'), about: mark('После исправления настройки повторяет сообщение из processes.messages: по нему начнётся заявка. Если заявка уже есть, нужна отметка force, и появится ещё одна.'), scope: 'system', kind: 'write', effect: 'outside',
  words: mark('повторить вебхук ещё раз непринятое сообщение retry webhook'),
  input: z.object({ process: processInput, id: z.number().int().positive().describe('Номер записи из processes.messages'), force: z.boolean().default(false).describe('true: начать ещё одну заявку, хотя по сообщению она уже есть') }), example: { process: 'Заказ с сайта', id: 1 },
  output: z.object({ state: z.string().describe('taken, skipped или repeat'), requests: z.array(z.string()).describe('id новых заявок') }), trace: (out, q) => ({ message: q.id, state: out.state }),
  run: async (q, ctx) => ctx.whole('POST', `/processes/${await find(ctx, q.process)}/hook/log/${q.id}/again`, { force: q.force }),
});
