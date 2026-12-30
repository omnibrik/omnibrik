// Документы для API и ИИ-агента. Своего раздела разрешений нет: документ открыт там же, где его строка или заявка.
import { z } from 'zod';
import { mark, tr } from '@crm/shared/i18n';
import type { ConsentView, PaperItem, PaperMade, PapersOf, WordCheck } from '@crm/shared/papers';
import { coverRoutes } from '../../core/coverage.ts';
import { bad } from '../../core/errors.ts';
import { ChoiceError, registerOperation, type OperationContext } from '../../core/operations.ts';
import { fromStrangers } from '../api/ops/strangers.ts';

coverRoutes(
  [{ part: 'papers' }, 'POST /papers', 'PATCH /papers/:id', 'POST /papers/:id/archive', 'PUT /papers/order'], [{ op: 'trash.restore' }, 'POST /papers/:id/restore'], [{ op: 'documents.word' }, 'POST /papers/word'],
  [{ none: 'Пробный вид в конструкторе, ничего не сохраняет. Готовый документ агент делает через documents.create' }, 'POST /papers/preview'],
  [{ op: 'documents.create' }, 'POST /documents'], [{ op: 'documents.retry' }, 'POST /documents/:id/retry'], [{ op: 'documents.consent' }, 'POST /documents/:id/consent'], [{ op: 'documents.recall' }, 'POST /consents/:id/close'],
  [{ none: 'Страница для человека снаружи: он открывает её по своей личной ссылке' }, 'POST /agree/:token', 'POST /agree/:token/code'],
);

const SCOPES = ['bases', 'processes'];
const about = {
  row: z.guid().optional().describe('id строки, о которой документ. Нужно одно из двух: row или request'),
  request: z.guid().optional().describe('id заявки, о которой документ'),
};
const consent = z.object({
  id: z.string().describe('id просьбы'), state: z.enum(['open', 'agreed', 'refused', 'closed']).describe('open ждём ответа, agreed согласен, refused не согласен, closed просьбу закрыли или вышел срок'), contact: z.string().describe('Куда приходит код. Середина закрыта точками'),
  link: z.string().nullable().describe('Личная ссылка клиента, пока ответа нет'), answeredAt: z.string().nullable().describe('Когда ответили'), note: z.string().describe('Почему не согласились'),
});
const output = z.object({
  id: z.string().describe('id документа'), title: z.string().describe('Название'), number: z.string().describe('Номер. Пусто: шаблон без номеров'), template: z.string().describe('Название шаблона'), version: z.number().describe('Версия шаблона, по которой сделан'),
  edition: z.number().describe('Версия самого документа: номер у всех версий один'), newest: z.boolean().describe('Это последняя версия'), status: z.enum(['making', 'ready', 'failed']).describe('making файлы ещё собираются, запросите documents.get через секунду; ready готов; failed не собрался'),
  error: z.string().nullable().describe('Почему не собрался или что вышло не так'), pdf: z.string().nullable().describe('id файла PDF для files.get'), word: z.string().nullable().describe('id файла Word для files.get'), createdAt: z.string().describe('Когда создан'), consents: z.array(consent).describe('Просьбы о согласии, новые сверху'),
});
const toConsent = (c: ConsentView): z.infer<typeof consent> => ({ id: c.id, state: c.state, contact: c.contact, link: c.link, answeredAt: c.answeredAt, note: c.note });
const toOutput = (d: PaperMade): z.infer<typeof output> => ({
  id: d.id, title: d.title, number: d.number, template: d.paper.name, version: d.paper.version, edition: d.edition, newest: !d.old, status: d.status, error: d.error, pdf: d.pdf, word: d.word, createdAt: d.createdAt, consents: d.consents.map(toConsent),
});
/** Название документа берётся из строки или заявки, а причину отказа пишет клиент. */
async function shown(ctx: OperationContext, list: PaperMade[]): Promise<void> {
  if (list.some((d) => d.consents.some((c) => c.note)) || (await fromStrangers(ctx.sql, { requests: list.flatMap((d) => d.requestId ?? []), rows: list.flatMap((d) => d.rowId ?? []) }))) ctx.foreign();
}
const query = (q: { row?: string; request?: string }): string => {
  if (!q.row === !q.request) throw bad(tr('Нужно одно из двух: row или request'));
  return q.row ? `rowId=${q.row}` : `requestId=${q.request}`;
};
const document = z.guid().describe('id документа из documents.find');
const ID = '0199f1c0-0000-7000-8000-000000000000';

registerOperation({
  id: 'documents.find', title: mark('Документы строки или заявки'), about: mark('Что уже создано по шаблонам и какие шаблоны подходят: счёт, акт, договор, этикетка.'), scope: SCOPES, kind: 'read', words: mark('счёт акт договор pdf word файл шаблон согласие'),
  input: z.object(about), example: { row: ID },
  output: z.object({
    templates: z.array(z.object({ id: z.string().describe('id шаблона'), name: z.string().describe('Название'), about: z.string().describe('Когда им пользоваться'), formats: z.array(z.enum(['pdf', 'word'])).describe('Какие файлы он даёт') })).describe('Шаблоны, по которым можно создать документ'),
    documents: z.array(output).describe('Созданные документы, новые сверху'), contacts: z.array(z.object({ id: z.string().describe('Передайте в documents.consent'), name: z.string().describe('Откуда контакт'), shown: z.string().describe('Адрес, скрытая часть закрыта точками') })).describe('Куда можно прислать просьбу о согласии'),
  }),
  run: async (q, ctx) => {
    const r = await ctx.call<PapersOf>('GET', `/papers/for?${query(q)}`);
    await shown(ctx, r.made);
    return { templates: r.papers.map((p) => ({ id: p.id, name: p.name, about: p.about, formats: p.formats })), documents: r.made.map(toOutput), contacts: r.contacts };
  },
});
registerOperation({
  id: 'documents.get', title: mark('Один документ'), about: mark('Готов ли документ, где его файлы и ответил ли клиент.'), scope: SCOPES, kind: 'read', input: z.object({ document }), example: { document: ID }, output,
  run: async (q, ctx) => {
    const d = await ctx.call<PaperMade>('GET', `/documents/${q.document}`);
    await shown(ctx, [d]);
    return toOutput(d);
  },
});
registerOperation({
  id: 'documents.create', title: mark('Создать документ'), about: mark('Делает документ по шаблону и даёт ему следующий номер. Номер занят навсегда, поэтому не создавайте документы на пробу. Чтобы повтор запроса не создал второй, пришлите заголовок Idempotency-Key.'), scope: SCOPES, kind: 'write',
  input: z.object({ template: z.string().min(1).max(200).describe('Шаблон: название или id из documents.find'), ...about, formats: z.array(z.enum(['pdf', 'word'])).min(1).max(2).optional().describe('Какие файлы нужны. Не задано: все, которые даёт шаблон'), replace: z.guid().optional().describe('id документа, которому нужна новая версия с тем же номером. Прежний файл остаётся') }),
  example: { template: 'Счёт', row: ID }, output, trace: (out) => ({ document: out.id }),
  run: async (q, ctx) => {
    const { papers } = await ctx.call<PapersOf>('GET', `/papers/for?${query(q)}`);
    const same = papers.filter((p) => p.id === q.template || p.name.trim().toLowerCase() === q.template.trim().toLowerCase());
    if (same.length !== 1) throw new ChoiceError(same.length ? tr('Шаблонов «{name}» несколько. Укажите id', { name: q.template }) : tr('Подходящего шаблона «{name}» нет', { name: q.template }), (same.length ? same : papers).map((p) => ({ id: p.id, name: p.name })));
    return toOutput(await ctx.call<PaperMade>('POST', '/documents', { paperId: same[0].id, rowId: q.row, requestId: q.request, formats: q.formats, before: q.replace, wait: false }));
  },
});
registerOperation({
  id: 'documents.retry', title: mark('Собрать документ ещё раз'), about: mark('Для документа, у которого файлы не собрались. Номер остаётся прежним. Документ из шага процесса пересобирает requests.retry.'), scope: SCOPES, kind: 'write',
  input: z.object({ document }), example: { document: ID }, output, trace: (out) => ({ document: out.id }),
  run: async (q, ctx) => toOutput(await ctx.call<PaperMade>('POST', `/documents/${q.document}/retry`)),
});
registerOperation({
  id: 'documents.word', title: mark('Загрузить файл Word в шаблон документа'), about: mark('Ставит в готовый шаблон свой файл .docx с метками {{Название поля}}. Если какая-то метка непонятна, шаблон не меняется, а в ответе написано, что исправить. Остальное в шаблоне меняет apply_config, раздел papers.'), scope: 'system', kind: 'write', words: mark('свой шаблон word docx метки договор загрузить'),
  input: z.object({ template: z.guid().describe('id шаблона'), file: z.guid().describe('id файла из files.add') }), example: { template: ID, file: ID },
  output: z.object({ saved: z.boolean().describe('Шаблон сохранён'), tags: z.array(z.string()).describe('Найденные метки'), problems: z.array(z.string()).describe('Что исправить в файле') }), trace: (_out, q) => ({ template: q.template }),
  run: async (q, ctx) => {
    const p = await ctx.call<PaperItem>('GET', `/papers/${q.template}`);
    const { word, problems } = await ctx.call<WordCheck>('POST', '/papers/word', { file: q.file, def: p.def });
    if (!problems.length) await ctx.call('PATCH', `/papers/${q.template}`, { def: { ...p.def, word }, version: p.version });
    return { saved: !problems.length, tags: [...word.tags, ...word.loops.flatMap((l) => l.tags)].map((t) => t.name), problems: problems.map((x) => x.text) };
  },
});
registerOperation({
  id: 'documents.consent', title: mark('Попросить клиента согласиться с документом'), about: mark('Клиент получает личную ссылку, вводит код и отвечает. Это простое подтверждение, а не усиленная электронная подпись. На почту и в чат ссылка уходит сама, при коде по SMS её отправляете вы.'), scope: SCOPES, kind: 'write', effect: 'clients',
  input: z.object({ document, contact: z.string().max(100).optional().describe('id контакта из documents.find'), address: z.string().max(300).optional().describe('Или другой адрес: почта или телефон с кодом страны') }), example: { document: ID, contact: 'chat' },
  output: consent.extend({ sent: z.boolean().describe('Ссылку система отправила сама. false: отправьте link клиенту') }),
  run: async (q, ctx) => {
    const r = await ctx.call<{ consent: ConsentView; sent: boolean }>('POST', `/documents/${q.document}/consent`, { contact: q.contact, address: q.address });
    return { ...toConsent(r.consent), sent: r.sent };
  },
});
registerOperation({
  id: 'documents.recall', title: mark('Закрыть просьбу о согласии'), about: mark('Ссылка перестаёт работать. Заявка, которая ждала ответа, идёт по ветке «Не согласился».'), scope: SCOPES, kind: 'write', effect: 'outside',
  input: z.object({ consent: z.guid().describe('id просьбы') }), example: { consent: ID }, output: z.object({ ok: z.boolean().describe('Готово') }),
  run: async (q, ctx) => {
    await ctx.call('POST', `/consents/${q.consent}/close`);
    return { ok: true };
  },
});
