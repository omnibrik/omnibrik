// Данные и работа. Инструментов четыре, а операций много: какая нужна, агент находит через find_operations.
import { z } from 'zod';
import { isObj } from '@crm/shared/config/doc';
import { mark, tr } from '@crm/shared/i18n';
import { askOf, listOperations, needOperation, readInput, runOperation, schemaOf, type Effect, type Operation } from '../../../core/operations.ts';
import { AppError } from '../../../core/errors.ts';
import { askHuman } from '../asks.ts';
import { ASK_BEFORE } from '@crm/shared/operations';
import { asks, data, humanOnly, opened, readForeign, say, seesData, setsUp, tool, whyAsked, type Agent, type Reply, type Tool } from '../common.ts';
import { allowed } from '../../config/engine.ts';
import { configParts, type ConfigPart } from '../../config/registry.ts';
import { findByWords } from '../find.ts';
import { noPayment } from '../money.ts';
import { outline } from '../outline.ts';

type Group = 'read' | 'write' | 'run';
/** Операции настройки у агента есть отдельными инструментами, «Кто я» отвечает get_structure. */
const ours = (op: Operation): boolean => !op.id.startsWith('config.') && op.id !== 'me.get';
const groupOf = (op: Operation): Group => (op.kind === 'read' ? 'read' : op.effect || op.kind === 'remove' ? 'run' : 'write');
const open = (a: Agent, group?: Group): Operation[] => listOperations().filter((op) => ours(op) && opened(a, op) && (!group || groupOf(op) === group));
const list = (group: Group) => (a: Agent): string => `${tr('Операции⟨API⟩')}: ${open(a, group).map((op) => `${op.id} (${tr(op.title)})`).join(', ')}.`;

function pickOperation(a: Agent, id: string, group: Group): Operation {
  const known = listOperations().find((x) => x.id === id && ours(x));
  if (!known) throw new AppError(404, 'missing', tr('Операции «{id}» нет. Есть: {list}', { id, list: open(a, group).map((x) => x.id).join(', ') }));
  const op = needOperation(a.rights, id);
  const own = groupOf(op);
  if (own !== group) throw new AppError(400, 'bad', tr('Операцию «{id}» выполняет инструмент {tool}', { id, tool: own }));
  return op;
}
/** Картинку модель смотрит, текст читает. Остальное ей не открыть, а адрес для скачивания работает только с ключом API. */
function present(op: Operation, output: unknown, lead?: string): Reply {
  if (op.id !== 'files.get' || !isObj(output)) return data(output, lead);
  const { content, url: _, ...file } = output;
  const type = String(file.mime ?? '');
  if (typeof content === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(type)) return { content: [...data(file).content, { type: 'image', data: content, mimeType: type }] };
  if (typeof content === 'string' && /^text\/|json|xml|csv/.test(type)) return data({ ...file, text: Buffer.from(content, 'base64').toString('utf8').slice(0, 50_000) });
  return data(file, tr('Содержимое такого файла прочитать нельзя, его откроет человек в CRM'));
}

const operation = z.string().min(1).max(60).describe('Имя операции');
const input = z.record(z.string(), z.unknown()).default({}).describe('Поля операции. Какие именно, показывает find_operations');
const changing = z.strictObject({
  operation, input, dry_run: z.boolean().default(false).describe('true: всё проверить и показать результат, но ничего не записывать'),
  ask_human: z.boolean().default(false).describe('true: не выполнять, а попросить человека. Он получит уведомление и кнопку. Нужно, когда ответ сказал, что такое делает только человек'),
  note: z.string().max(1000).default('').describe('Для ask_human: зачем это, одной-двумя фразами для человека'),
});

/** Устройство системы меняют не операции, а документ. Без подсказки агент искал бы среди данных то, чего там нет. */
const setup = (p: ConfigPart): string => [
  tr('Настройка системы: apply_config, раздел {key} ({name}). {about}', { key: p.key, name: tr(p.title), about: tr(p.about) }),
  ...(p.removable?.length && !p.single ? [tr('Удалить: apply_config с doc { "remove": ["{key}.ключ"] }. Ключи покажет get_structure, вернуть можно через undo_config', { key: p.key })] : []),
  tr('Свойства раздела: get_guide с topic: "config" и name: "{key}"', { key: p.key }),
].join('\n');

export const workTools: Tool[] = [
  tool({
    name: 'find_operations', title: mark('Какие есть действия с данными'), hints: { reads: true, again: true }, when: seesData,
    about: mark('Как сделать то, о чём просят: ищет по обычным словам среди действий с людьми, деньгами, строками, заявками и среди разделов настройки. Показывает поля операции с пояснениями и пример. Вызывайте один раз перед первой незнакомой операцией. Без query: короткий список, с query: подробности подходящих.'),
    input: z.strictObject({ query: z.string().max(200).default('').describe('Имя операции или слова: «rows.find», «добавь сотрудника», «сколько денег на счетах»') }),
    async run(q, a) {
      const all = open(a);
      const words = q.query.split(/[\s,;]+/).filter(Boolean);
      const exact = all.filter((op) => words.includes(op.id));
      const found = exact.length ? exact.map((op) => ({ op })) : findByWords(q.query, all, setsUp(a, 'read') ? configParts().filter((p) => allowed(a.user, p)) : []);
      const head = (op: Operation) => `${groupOf(op)} ${op.id}: ${tr(op.title)}. ${tr(op.about)}`;
      if (!words.length || !found.length) return say([...(words.length ? [tr('По этим словам ничего не нашлось. Вот всё, что есть')] : []), ...all.map(head)].join('\n'));
      const detail = (op: Operation) => {
        const kind = askOf(op.effect);
        return [
          head(op), ...(kind && asks(a, kind) ? [tr('Перед этим спрашивают человека: вызовите с ask_human: true')] : []),
          tr('Поля input, звёздочкой отмечены обязательные:'), ...outline(schemaOf(op.input, 'input')).map((l) => `  ${l}`), `${tr('Пример')}: ${JSON.stringify({ operation: op.id, input: op.example ?? {} })}`,
        ].join('\n');
      };
      return say(found.map((x) => ('part' in x ? setup(x.part) : detail(x.op))).join('\n\n'));
    },
  }),
  tool({
    name: 'read', title: mark('Прочитать данные'), hints: { reads: true, again: true }, when: (a) => seesData(a) && open(a, 'read').length > 0, more: list('read'),
    about: mark('Строки баз, заявки, задачи, переписка, отчёты: только то, что открыто этому подключению. Ничего не меняет. Длинное приходит страницами: для следующей передайте offset из next.'),
    input: z.strictObject({ operation, input }),
    async run(q, a) {
      const op = pickOperation(a, q.operation, 'read');
      const r = await runOperation(a.app, a.caller, op.id, q.input);
      if (r.foreign) await readForeign(a);
      return present(op, r.output);
    },
  }),
  tool({
    name: 'write', title: mark('Записать данные'), hints: { destroys: true }, when: (a) => seesData(a) && open(a, 'write').length > 0, more: list('write'),
    about: mark('Обычные правки, которые видны в истории и которые можно поправить: строки, комментарии, взять или передать задачу, загрузить файл. Повторный вызов запишет ещё раз.'),
    input: changing,
    run: (q, a) => perform(a, pickOperation(a, q.operation, 'write'), q),
  }),
  tool({
    name: 'run', title: mark('Выполнить действие'), hints: { destroys: true, outside: true }, when: (a) => seesData(a) && open(a, 'run').length > 0, more: list('run'),
    about: mark('Действия, которые двигают работу дальше или уходят людям: запустить процесс, выполнить задачу, подтвердить или отказать, написать клиенту, удалить строки в корзину. Перед выплатой денег и тем, что нельзя отменить, обычно спрашивают человека: ответ скажет об этом, тогда повторите с ask_human: true.'),
    input: changing,
    run: (q, a) => perform(a, pickOperation(a, q.operation, 'run'), q),
  }),
];

async function perform(a: Agent, op: Operation, q: z.output<typeof changing>): Promise<Reply> {
  // Свои транзакции операция ведёт сама, пробного запуска у неё нет.
  if (q.dry_run && op.own) throw new AppError(400, 'bad', tr('У этой операции нет пробного запуска'));
  if (q.ask_human && !q.dry_run) {
    // Проверяем сразу: просьба, которая заведомо не выполнится, человеку не нужна.
    if (op.own) readInput(op, q.input);
    else await runOperation(a.app, a.caller, op.id, q.input, { dry: true });
    const ask = await askHuman(a, { kind: 'operation', title: tr(op.title), note: q.note, payload: { operation: op.id, input: q.input } });
    return data({ ask: ask.id, url: ask.url }, tr('Ничего не сделано. Человек получил просьбу, дайте ему и ссылку'));
  }
  const refuse = (list: (Effect | undefined)[]) => {
    const kind = list.map(askOf).find((k) => k && asks(a, k));
    if (!kind) return;
    const why = kind === 'remove' ? tr('«{name}» отменить нельзя, поэтому это делает человек. Ничего не сделано.', { name: tr(op.title) })
      : tr('«{name}»: перед этим спрашивают человека ({kind}). Ничего не сделано.', { name: tr(op.title), kind: tr(ASK_BEFORE[kind].name).toLowerCase() });
    throw humanOnly(`${why}${whyAsked(a, kind)}`);
  };
  if (!q.dry_run) refuse([op.effect]);
  const r = await runOperation(a.app, a.caller, op.id, q.input, {
    dry: q.dry_run,
    check: async (tx, _output, effects) => {
      if (!q.dry_run) refuse(effects);
      if (asks(a, 'money')) await noPayment(tx);
    },
  });
  if (r.foreign) await readForeign(a);
  // Перемену в устройстве системы возвращает история: она вернёт всё сразу.
  const back = q.dry_run ? null : r.history && setsUp(a, 'write') ? tr('Вернуть: undo_config с history: {id}', { id: r.history }) : op.back?.(r.output, readInput(op, q.input));
  return present(op, r.output, q.dry_run ? tr('Пробный запуск: ничего не записано. Вот что получилось бы') : [tr('Готово'), ...(back ? [back] : [])].join('. '));
}
