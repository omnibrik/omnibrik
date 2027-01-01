// Системные действия для конструктора процессов: ведомость и курсы.
import { registerAction, type ActionContext } from '../../core/actions.ts';
import { choiceOf } from '../../core/choices.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { ratesChanged } from '../../core/rates.ts';
import type { FieldDef } from '@crm/shared/fields';
import { live, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import type { Db } from '../../db.ts';
import { dayNow } from '../../core/day.ts';
import { lastDecision } from '../engine/decided.ts';
import { giveAdvance } from './advances.ts';
import { changed, needMain } from './common.ts';
import { countFinal, payFinal } from './dismissal.ts';
import { accountFor, approvePayroll, buildPayroll, companiesToPay, finalPay, holdPayroll, loadItems, missingRates, payPayroll, payQueue, previousMonth, sumMain, type Payroll } from './payroll.ts';
import { currentRate, isJump, writeRate } from './providers.ts';

const PAYROLL: FieldDef = live({ id: 'payrollId', name: 'Ведомость', type: 'text', required: true });
const LEAVER: FieldDef[] = live([{ id: 'userId', name: 'Сотрудник', type: 'user', required: true }, { id: 'lastDay', name: 'Последний день', type: 'date', required: true }]);

/** Кто выполнил последнюю задачу заявки: он и отправил деньги. */
async function lastDoer(tx: Db, ctx: ActionContext): Promise<string | null> {
  const [t] = await tx<{ done_by: string | null }[]>`select done_by from tasks where request_id = ${ctx.requestId} and status = 'done' and done_by is not null order by done_at desc, id desc limit 1`;
  return t?.done_by ?? ctx.starterId;
}

/** Кто принял решение на последнем пройденном подтверждении заявки. */
async function decider(tx: Db, ctx: ActionContext): Promise<string> {
  const last = await lastDecision(tx, ctx.requestId);
  const id = last ? last.by : ctx.starterId;
  if (!id) throw bad('Не ясно, кто утвердил ведомость. Поставьте перед этим действием подтверждение, которое принимает сотрудник');
  return id;
}

/** Когда компаний несколько, шаг собирает по ведомости на каждую и передаёт их дальше одним значением. */
async function holdAll(tx: Db, value: unknown): Promise<Payroll[]> {
  await payQueue(tx);
  const list: Payroll[] = [];
  for (const id of String(value).split(',').map((x) => x.trim()).filter(Boolean)) list.push(await holdPayroll(tx, id));
  if (!list.length) throw missing('Такой ведомости нет');
  return list;
}

/** Без основной валюты суммы складывать не в чем. Говорим об этом до заявки, а не после всех согласований. */
const noMain = (): string | undefined => (mainCurrency() ? undefined : tr('Сначала выберите основную валюту: «Финансы», «Настройки»'));
export function registerFinanceActions(): void {
  registerAction({
    id: 'payroll.create', lack: noMain, name: tr('Собрать зарплатную ведомость'), cap: 'payroll_prepare',
    about: tr('Собирает ставки и начисления за месяц и отправляет ведомость на проверку. Без даты берётся прошлый месяц, а для аванса текущий. Если ведомость уже собрана, но не утверждена, пересобирает её. Когда своих компаний несколько, собирает ведомость каждой, где есть кому платить: дальше они идут вместе, а платит каждая со своего счёта'),
    inputs: [
      { id: 'month', name: tr('Месяц'), type: 'date', hint: tr('Любой день нужного месяца. Пусто: прошлый месяц, для аванса текущий') },
      { id: 'kind', name: tr('Что собрать'), type: 'list', options: [{ id: 'salary', label: tr('Зарплата') }, { id: 'advance', label: tr('Аванс') }], hint: tr('Пусто: зарплата') },
      { id: 'companyId', name: tr('Наша компания'), type: 'text', pick: 'company', hint: tr('Пусто: все компании') },
    ],
    outputs: [{ id: 'payrollId', name: tr('Ведомость'), type: 'text' }, { id: 'total', name: tr('Сумма ведомости'), type: 'money' }],
    run: async (tx, inputs, ctx) => {
      const kind = inputs.kind === 'advance' ? 'advance' : 'salary';
      const month = inputs.month ? String(inputs.month).slice(0, 7) : kind === 'advance' ? (await dayNow(tx)).slice(0, 7) : await previousMonth(tx);
      const companies = inputs.companyId ? [String(inputs.companyId)] : await companiesToPay(tx, month);
      const ids: string[] = [];
      let total = 0;
      for (const companyId of companies.length ? companies : [undefined]) {
        const p = await buildPayroll(tx, month, ctx.starterId, { requestId: ctx.requestId, review: true, existing: 'rebuild', kind, companyId });
        const items = await loadItems(tx, p);
        const sum = sumMain(items);
        if (sum === null) throw bad(tr('Нет курса {list}, поэтому сумму ведомости не посчитать. Добавьте курс и повторите', { list: missingRates(items).join(', ') }));
        ids.push(p.id);
        total += sum;
      }
      return { payrollId: ids.join(','), total };
    },
  });
  registerAction({
    id: 'payroll.approve', lack: noMain, name: tr('Утвердить ведомость'), cap: 'payroll_approve',
    about: tr('Фиксирует суммы и курсы ведомости. Утвердившим считается тот, кто принял решение на предыдущем подтверждении: ему нужно право утверждать зарплаты, и собирать эту ведомость он не должен'),
    inputs: [PAYROLL], outputs: [],
    run: async (tx, inputs, ctx) => {
      const by = await decider(tx, ctx);
      for (const p of await holdAll(tx, inputs.payrollId)) await approvePayroll(tx, p, by);
      return {};
    },
  });
  registerAction({
    id: 'payroll.pay', lack: noMain, name: tr('Записать выплату зарплаты'), cap: 'finance_operate', about: tr('Проводит расход на всю сумму утверждённой ведомости. Второй раз ту же ведомость не выплатить. Если ведомостей несколько, каждая компания платит со своего счёта: выбранного или указанного у неё для зарплаты'),
    inputs: [PAYROLL, { id: 'accountId', name: tr('Счёт'), type: 'text', required: true, pick: 'account' }],
    outputs: [{ id: 'operationId', name: tr('Операция'), type: 'text' }],
    run: async (tx, inputs, ctx) => {
      const userId = await lastDoer(tx, ctx);
      const done: string[] = [];
      for (const p of await holdAll(tx, inputs.payrollId)) {
        const id = await payPayroll(tx, p, { accountId: await accountFor(tx, p.companyId, String(inputs.accountId)), userId, requestId: ctx.requestId });
        if (id) done.push(id);
      }
      return { operationId: done.join(',') || null };
    },
  });
  registerAction({
    id: 'payroll.advance', lack: noMain, name: tr('Выплатить аванс сотруднику'), cap: 'payroll_approve',
    about: tr('Проводит расход и запоминает аванс: ближайшие ведомости вычтут его из зарплаты, а чего не хватит, перенесут на следующий месяц. По одной заявке аванс выплачивается один раз. Перед этим действием поставьте подтверждение'),
    inputs: [
      { id: 'userId', name: tr('Сотрудник'), type: 'user', required: true }, { id: 'currency', name: tr('Валюта аванса'), type: 'currency', hint: tr('В ней запомнится долг. Пусто: основная валюта') }, { id: 'amount', name: tr('Сумма'), type: 'money', required: true, currencyField: 'currency' },
      { id: 'accountId', name: tr('Счёт'), type: 'text', required: true, pick: 'account', hint: tr('Если сотруднику платит другая компания, деньги спишутся с её счёта для зарплаты') }, { id: 'comment', name: tr('Комментарий'), type: 'text' },
    ],
    outputs: [{ id: 'operationId', name: tr('Операция'), type: 'text' }],
    run: async (tx, inputs, ctx) => {
      const { operationId } = await giveAdvance(tx, { userId: String(inputs.userId), amount: Number(inputs.amount), currency: inputs.currency ? String(inputs.currency) : needMain(), accountId: String(inputs.accountId), requestId: ctx.requestId, comment: inputs.comment ? String(inputs.comment) : '', by: await lastDoer(tx, ctx) });
      return { operationId };
    },
  });
  registerAction({
    id: 'payroll.final', lack: noMain, name: tr('Посчитать расчёт при увольнении'), cap: 'payroll_prepare',
    about: tr('Считает, сколько должны человеку: ставка и часы за неоплаченные дни по последний и все неоплаченные начисления, минус удержания и невозвращённый аванс. Ничего не записывает и не платит. «Платить отдельно» берётся из настроек финансов: нет значит, что последний месяц заплатит зарплатная ведомость'),
    inputs: LEAVER,
    outputs: [
      { id: 'total', name: tr('Сумма расчёта'), type: 'money' }, { id: 'text', name: tr('Из чего сложился расчёт'), type: 'long' },
      { id: 'separate', name: tr('Платить отдельно'), type: 'bool' }, { id: 'basis', name: tr('Отметка расчёта'), type: 'text' },
    ],
    run: async (tx, inputs) => {
      const f = await countFinal(tx, { userId: String(inputs.userId), lastDay: String(inputs.lastDay).slice(0, 10) });
      return { total: f.total, text: f.text, separate: (await finalPay(tx)) === 'separate', basis: f.basis };
    },
  });
  registerAction({
    id: 'payroll.settle', lack: noMain, name: tr('Выплатить расчёт'), cap: 'payroll_approve',
    about: tr('Проводит расход и закрывает дни по последний и неоплаченные начисления: зарплатная ведомость их больше не посчитает. Второй раз за те же дни не заплатит. Перед этим действием поставьте подтверждение'),
    inputs: [
      ...LEAVER, { id: 'amount', name: tr('Сумма'), type: 'money', required: true }, { id: 'accountId', name: tr('Счёт'), type: 'text', required: true, pick: 'account' },
      { id: 'basis', name: tr('Отметка расчёта'), type: 'text', hint: tr('Из действия «Посчитать расчёт при увольнении». С ней выплата остановится, если данные с тех пор изменились') },
    ],
    outputs: [{ id: 'operationId', name: tr('Операция'), type: 'text' }],
    run: async (tx, inputs, ctx) => ({
      operationId: await payFinal(tx, {
        userId: String(inputs.userId), lastDay: String(inputs.lastDay).slice(0, 10), amount: Number(inputs.amount), accountId: String(inputs.accountId), basis: inputs.basis ? String(inputs.basis) : null,
        requestId: ctx.requestId, by: await lastDoer(tx, ctx),
      }),
    }),
  });
  registerAction({
    id: 'rate.set', lack: noMain, name: tr('Записать курс'), cap: 'finance_settings', about: tr('Записывает новый курс валюты в выбранный набор. Резкий скачок останавливает заявку: его проверяет человек'),
    inputs: [{ id: 'setId', name: tr('Набор курсов'), type: 'text', required: true, pick: 'rateSet' }, { id: 'currency', name: tr('Валюта'), type: 'currency', required: true }, { id: 'rate', name: tr('Курс'), type: 'number', required: true, hint: tr('Сколько основной валюты стоит единица') }],
    outputs: [],
    run: async (tx, inputs, ctx) => {
      const [setId, code, rate] = [String(inputs.setId), String(inputs.currency), Number(inputs.rate)];
      if (code === needMain()) throw bad('Курс основной валюты всегда 1');
      if (!Number.isFinite(rate) || rate <= 0) throw bad(tr('Курс {code} должен быть больше нуля', { code }));
      const [set] = await tx`select name from rate_sets where id = ${setId} and archived_at is null for update`;
      if (!set) throw missing('Такого набора курсов нет');
      const before = currentRate(setId, code);
      const times = await choiceOf(tx, 'rateJump');
      if (isJump(before, rate, times)) throw conflict(tr('Курс {code} изменился с {before} на {rate}, это больше чем в {times} {times|раз|раза|раз}. Если он верный, введите его вручную в разделе «Финансы», «Курсы» и повторите шаг', { code, before: before ?? '', rate, times: times! }));
      await writeRate(tx, { setId, code, rate, userId: ctx.starterId });
      await audit(tx, { userId: ctx.starterId, action: 'change', entity: 'rate', entityId: setId, title: `${code}, ${set.name}`, data: { before, after: rate, requestId: ctx.requestId } });
      await ratesChanged(tx);
      await changed(tx);
      return {};
    },
  });
}
