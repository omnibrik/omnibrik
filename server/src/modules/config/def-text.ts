// Что поменялось в процессе, по шагам и без технических слов.
import { same, type Obj } from '@crm/shared/config/doc';
import { live, tr } from '@crm/shared/i18n';
import type { DateStart, Executor, HookStart, ProcessDef, ScheduleStart, Start, Step } from '@crm/shared/process';
import { ruled, tellSight, viewerName } from '@crm/shared/sight';
import { allSteps, branchesOf } from '@crm/shared/tree';
import { doerStep } from '@crm/shared/values';

type Name = (ref: string) => string;

function whoText(w: Executor | null, name: Name): string {
  switch (w?.kind) {
    case 'role': return w.shift ? tr('{role}, кто сейчас на смене,', { role: name(w.roleId) }) : name(w.roleId);
    case 'user': return tr('Сотрудник');
    case 'starter': return tr('Автор заявки');
    case 'lead': return w.of === undefined ? tr('Руководитель команды заявки') : tr('Руководитель команды из поля');
    case 'ref': return doerStep(w.ref) ? tr('Исполнитель другого шага') : tr('Сотрудник из поля');
    case 'external': return w.label;
    default: return tr('Кто-то');
  }
}
const plain = (t: string) => t.replace(/\{\{[^{}]+\}\}/g, '…').trim();
export function stepText(s: Step, name: Name): string {
  if (s.title) return s.title;
  switch (s.kind) {
    case 'task':
    case 'approval': return `${whoText(s.who, name)} ${plain(s.action) || (s.kind === 'task' ? tr('выполняет задачу') : tr('подтверждает'))}`;
    case 'issue': return tr('Выдать строки базы {baseId}', { baseId: s.baseId ? name(s.baseId) : '' }).trim();
    case 'record': return tr('{value} строку базы {baseId}', { value: { create: tr('Создать'), update: tr('Изменить'), find: tr('Найти') }[s.op], baseId: s.baseId ? name(s.baseId) : '' }).trim();
    case 'money': return { income: tr('Записать доход'), expense: tr('Записать расход'), accrual: tr('Начислить сотруднику') }[s.op];
    case 'calc': return tr('Посчитать «{name}»', { name: s.field.name });
    case 'convert': return tr('Пересчитать в другую валюту «{name}»', { name: s.field.name });
    case 'http': return tr('Запрос в сервис');
    case 'tool': return s.tool ? tr('Инструмент сервиса «{name}»', { name: s.tool }) : tr('Инструмент сервиса');
    case 'ai': return tr('ИИ заполняет: {list}', { list: s.fill.map((f) => f.name).join(', ') });
    case 'condition': return s.question || tr('Условие');
    case 'parallel': return tr('Параллельно');
    case 'wait': return s.mode !== 'change' ? tr('Подождать') : s.baseId ? tr('Дождаться изменения строки базы {base}', { base: name(s.baseId) }) : tr('Дождаться изменения строки');
    case 'notify': return tr('Уведомить: {who}', { who: whoText(s.who, name) });
    case 'message': return s.wait ? tr('Написать клиенту и дождаться ответа') : tr('Написать клиенту');
    case 'mail': return tr('Отправить письмо «{subject}»', { subject: plain(s.subject) || '…' });
    case 'paper': return s.paperId ? tr('Создать документ {name}', { name: name(s.paperId) }) : tr('Создать документ');
    case 'subprocess': return tr('Запустить {processId}', { processId: s.processId ? name(s.processId) : tr('другой процесс') });
    case 'each': return tr('Для каждой строки базы {base}', { base: s.baseId ? name(s.baseId) : '…' });
    case 'answer': return tr('Дождаться ответа сервиса');
    case 'total': return tr('Посчитать по базе {base}: «{name}»', { base: s.baseId ? name(s.baseId) : '…', name: s.field.name });
    case 'action': return tr('Системное действие');
    case 'goto': return tr('Вернуть назад');
    case 'end': return tr('Закончить: {label}', { label: s.label });
    default: return ({ code: tr('Код'), calculator: tr('Калькулятор') } as Record<string, string>)[(s as { kind: string }).kind] ?? tr('Шаг');
  }
}
export function startText(s: Start, name: Name): string {
  switch (s.kind) {
    case 'button': return tr('по кнопке');
    case 'row': return tr('{value} в базе {baseId}', { value: s.on === 'create' ? tr('когда появилась строка') : tr('когда изменилась строка'), baseId: s.baseId ? name(s.baseId) : '' }).trim();
    case 'date': {
      const when = `${dateStartText(s)} ${s.baseId ? name(s.baseId) : ''}`.trim();
      return !s.missed ? when : s.shift.dir === 'before' ? tr('{when}, а если осталось меньше, то сразу', { when }) : tr('{when}, а если этот день уже прошёл, то сразу', { when });
    }
    case 'schedule': return scheduleText(s);
    case 'link': return tr('по ссылке для любого человека');
    case 'webhook': return tr('запросом из другого сервиса');
    case 'client': return s.on === 'first' ? tr('когда клиент начал диалог') : tr('когда клиент написал');
    case 'mail': return s.mailboxId ? tr('когда пришло письмо в ящик {name}', { name: name(s.mailboxId) }) : tr('когда пришло письмо');
  }
}

const dateStartText = (s: DateStart): string => {
  const { n, unit, dir } = s.shift;
  const span = { min: tr('{n} {n|минуту|минуты|минут}', { n }), hour: tr('{n} {n|час|часа|часов}', { n }), day: tr('{n} {n|день|дня|дней}', { n }), workday: tr('{n} {n|рабочий день|рабочих дня|рабочих дней}', { n }), week: tr('{n} {n|неделю|недели|недель}', { n }), month: tr('{n} {n|месяц|месяца|месяцев}', { n }) }[unit];
  if (!n) return s.yearly ? tr('каждый год в день из строки базы') : tr('в день из строки базы');
  if (dir === 'before') return s.yearly ? tr('каждый год за {span} до даты в строке базы', { span }) : tr('за {span} до даты в строке базы', { span });
  return s.yearly ? tr('каждый год через {span} после даты в строке базы', { span }) : tr('через {span} после даты в строке базы', { span });
};
const scheduleText = (s: ScheduleStart): string => {
  const { time } = s;
  const n = s.n ?? 1;
  switch (s.every) {
    case 'min': return s.workdays ? tr('по рабочим дням каждые {n} {n|минуту|минуты|минут}', { n }) : tr('каждые {n} {n|минуту|минуты|минут}', { n });
    case 'hour': return s.workdays ? tr('по рабочим дням каждые {n} {n|час|часа|часов}', { n }) : tr('каждые {n} {n|час|часа|часов}', { n });
    case 'day': return s.workdays ? tr('каждый рабочий день в {time}', { time }) : s.days ? tr('в выбранные дни недели в {time}', { time }) : tr('каждый день в {time}', { time });
    case 'week': return tr('каждую неделю в {time}', { time });
    case 'month': return s.last ? tr('в последний день месяца в {time}', { time }) : tr('каждый месяц в {time}', { time });
  }
};

/** Настройки самого шага, без вложенных: о них скажут отдельно. */
const own = (s: Step) => ({ ...s, ...(branchesOf(s).length ? { branches: branchesOf(s).map(({ steps: _, ...b }) => b) } : {}) });
const places = (def: ProcessDef) => {
  const out = new Map<string, string>();
  const walk = (steps: Step[], branch: string) => {
    const ids = steps.map((s) => s.id);
    steps.forEach((s, i) => {
      out.set(s.id, `${branch}:${ids[i - 1] ?? ''}`);
      for (const b of branchesOf(s)) walk(b.steps, b.id);
    });
  };
  walk(def.steps, '');
  return out;
};
const PROPS: [string, string][] = live([['mailboxId', 'почтовый ящик'], ['to', 'кому или во что'], ['subject', 'тема письма'], ['bulk', 'рассылка ли это'], ['connectionId', 'сервис'], ['tool', 'инструмент'], ['task', 'задание для ИИ'], ['give', 'что видит ИИ'], ['talk', 'сколько переписки видит ИИ'], ['fill', 'что заполняет ИИ'], ['check', 'когда ответ проверяет человек'], ['who', 'исполнитель'], ['action', 'что делает'], ['form', 'форма'], ['due', 'срок'], ['late', 'что при просрочке'], ['watchers', 'кто следит'], ['reject', 'куда вернуть при отказе'], ['afterReject', 'что после ветки «Отказ»'], ['mode', 'как решают'], ['filter', 'условие'],
  ['branches', 'условия веток'], ['expr', 'формула'], ['amount', 'сумма'], ['rate', 'курс'], ['markup', 'наценка'], ['accountId', 'счёт'], ['categoryId', 'статья'], ['text', 'текст'], ['set', 'что записать'], ['owner', 'кто отвечает за строку'], ['url', 'адрес'], ['code', 'код'], ['title', 'подпись'],
  ['guide', 'инструкция'], ['wait', 'ждать ли ответа'], ['reply', 'куда записать ответ'], ['files', 'вложения'], ['perTake', 'сколько выдать'], ['perDay', 'дневной предел'], ['editable', 'какие поля заполняет'],
  ['order', 'порядок строк'], ['limit', 'сколько строк за раз'], ['sum', 'что сложить'], ['rates', 'набор курсов'], ['accept', 'какой ответ подходит'], ['save', 'что взять из ответа'], ['sign', 'проверка подписи'], ['of', 'по какому полю считать'], ['reveal', 'какое скрытое значение показать'], ['view', 'что показать исполнителю'], ['see', 'что видно в выданной строке'],
  ['target', 'какая строка'], ['rows', 'ждать всех строк или любой'], ['within', 'сколько ждать изменения строки']]);
/** Правила «кому видно», которые изменились: по каждому полю своими словами. */
function sightLines(a: ProcessDef, b: ProcessDef, name: Name): string[] {
  const [was, now] = [ruled(a), ruled(b)].map((r) => new Map(r.fields.filter((f) => !r.taken.has(f.id)).map((f) => [f.id, f])));
  const names = { role: (id: string) => name(id), step: (s: Step) => stepText(s, name) };
  return [...now.values()].filter((f) => !same(f.see, was.get(f.id)?.see)).map((f) => (f.see ? tr('Кому видно «{name}». {rule}', { name: f.name, rule: tellSight(f.see, (who) => viewerName(who, b, names)) }) : tr('«{name}» снова видят все, кому открыта заявка', { name: f.name })));
}

const HOOK_PROPS: [keyof HookStart, string][] = live([['take', 'что в какое поле положить'], ['each', 'по какому списку заводить несколько заявок'], ['accept', 'какие сообщения брать'], ['once', 'защита от повторов'], ['sign', 'проверка отправителя'], ['check', 'ответ на проверку адреса']]);
const hookChanges = (a: HookStart, b: HookStart): string[] => HOOK_PROPS.filter(([k]) => !same(a[k] ?? null, b[k] ?? null)).map(([, t]) => t);

export function defLines(a: ProcessDef, b: ProcessDef, name: Name): string[] {
  const out: string[] = [];
  if (!same(a.start, b.start)) out.push(a.start.kind === 'webhook' && b.start.kind === 'webhook' ? tr('Сообщения сервиса, изменится: {list}', { list: hookChanges(a.start, b.start).join(', ') || tr('порядок настроек') }) : startText(a.start, name) === startText(b.start, name) ? tr('Другие условия запуска') : tr('Запуск: {start} → {start2}', { start: startText(a.start, name), start2: startText(b.start, name) }));
  const [x, y] = [a.form.map((f) => f.id), b.form.map((f) => f.id)];
  const added = b.form.filter((f) => !x.includes(f.id)).map((f) => tr('«{name}»', { name: f.name }));
  const gone = a.form.filter((f) => !y.includes(f.id)).map((f) => tr('«{name}»', { name: f.name }));
  if (added.length) out.push(tr('В форму запуска добавятся поля: {list}', { list: added.join(', ') }));
  if (gone.length) out.push(tr('Из формы запуска исчезнут поля: {list}', { list: gone.join(', ') }));
  const edited = b.form.filter((f) => a.form.some((o) => o.id === f.id && !same(o, f))).map((f) => tr('«{name}»', { name: f.name }));
  if (edited.length) out.push(tr('Изменятся поля формы запуска: {list}', { list: edited.join(', ') }));
  if (!added.length && !gone.length && x.join() !== y.join()) out.push(tr('Другой порядок полей в форме запуска'));
  out.push(...sightLines(a, b, name));
  if (a.title !== b.title) out.push(tr('Другое название заявки'));
  if (!same(a.guide, b.guide)) out.push(tr('Другая общая инструкция'));
  if (!same(a.teams, b.teams)) out.push(b.teams ? tr('Доступен командам: {list}', { list: b.teams.map(name).join(', ') || tr('никаким') }) : tr('Доступен всем командам'));
  const [was, now] = [allSteps(a.steps), allSteps(b.steps)];
  const [from, to] = [places(a), places(b)];
  for (const s of now) {
    const old = was.find((o) => o.id === s.id);
    if (!old) out.push(tr('Новый шаг: {n}', { n: stepText(s, name) }));
    else {
      const [p, q] = [own(old) as unknown as Obj, own(s) as unknown as Obj];
      if (!same(p, q)) {
        const what = PROPS.filter(([k]) => !same(p[k], q[k])).map(([, t]) => t);
        out.push(tr('Шаг «{old}» изменится{value}', { old: stepText(old, name), value: what.length ? `: ${what.join(', ')}` : '' }));
      }
    }
  }
  for (const s of was) if (!now.some((o) => o.id === s.id)) out.push(tr('Исчезнет шаг: {n}', { n: stepText(s, name) }));
  // Сосед мог смениться из-за добавления или удаления, поэтому о перестановке говорим, только если набор шагов тот же.
  if (was.length === now.length && was.every((s) => to.has(s.id)) && [...from].some(([id, place]) => to.get(id) !== place)) out.push(tr('Шаги идут в другом порядке'));
  return out;
}
