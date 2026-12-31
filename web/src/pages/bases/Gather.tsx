// Настройка сводного поля и поля из связанной строки: по какой связи искать строки, что с ними сделать и кому показывать.
import { everything, fitsRollup, isGathered, kindOf, ORDERED_TYPES, ROLLUPS, SYSTEM_FIELDS, type FieldDef, type RollupOp } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { currencyOptions, matchCurrencies } from '../../ui/fields';
import { FilterEditor } from '../../ui/FilterEditor';
import { Loading, Picker, Select, Toggle } from '../../ui/kit';

/** Поле типа «Связь» другой базы, которое ссылается на эту. */
export interface LinkedField { id: string; name: string; baseId: string; base: string }
export interface Structure { id: string; key: string | null; name: string; icon: string; about: string; titleField: string | null; fields: FieldDef[]; systemFields: string[]; linked: LinkedField[]; doubles: string[] | null }
type Patch = (patch: Partial<FieldDef>) => void;
interface Way { key: string; via: string; back: boolean; baseId: string; label: string }

/** Связи, по которым поле этого типа умеет искать строки. */
export function waysOf(field: FieldDef, fields: FieldDef[], linked: LinkedField[], baseName: (id: string) => string): Way[] {
  const own = fields.filter((f) => f.type === 'link' && f.linkBaseId).map((f) => ({ key: `own:${f.id}`, via: f.id, back: false, baseId: f.linkBaseId!, label: field.type === 'lookup' ? tr('«{base}»: выбранная в поле «{name}»', { base: baseName(f.linkBaseId!), name: f.name }) : tr('«{base}»: выбранные в поле «{name}»', { base: baseName(f.linkBaseId!), name: f.name }) }));
  const others = linked.map((f) => ({ key: `back:${f.id}`, via: f.id, back: true, baseId: f.baseId, label: tr('«{base}» по полю «{name}»', { base: f.base, name: f.name }) }));
  return field.type === 'lookup' ? own : [...others, ...own];
}
/** С чего начинается новое поле: единственную связь выбирать незачем. */
export function startGather(type: FieldDef['type'], field: FieldDef, fields: FieldDef[], linked: LinkedField[]): Partial<FieldDef> {
  const ways = waysOf({ ...field, type }, fields, linked, String);
  const way = ways.find((w) => w.via === field.via && w.back === !!field.back) ?? ways[0];
  return { type, via: way?.via, back: way?.back || undefined, of: undefined, op: type === 'rollup' ? 'count' : undefined };
}
/** Что из настройки уходит на сервер. Остальное: тип результата, валюту и варианты он выводит сам. */
export const gatherBody = (f: FieldDef) =>
  isGathered(f) ? { via: f.via ?? null, back: !!f.back, op: f.type === 'rollup' ? (f.op ?? null) : null, of: f.op === 'count' ? null : (f.of ?? null), where: f.type === 'rollup' && f.where?.items.length ? f.where : null, by: f.op === 'last' ? (f.by ?? null) : null, into: f.into ?? null, partial: !!f.partial } : {};

export function GatherEditor({ field, fields, linked, errors, onChange }: { field: FieldDef; fields: FieldDef[]; linked: LinkedField[]; errors: Record<string, string>; onChange: Patch }) {
  const d = useDirectory();
  const rollup = field.type === 'rollup';
  const ways = waysOf(field, fields, linked, (id) => d.base(id)?.name ?? '…');
  const way = ways.find((w) => w.via === field.via && w.back === !!field.back);
  const { data } = useGet<Structure>(way ? `/bases/${way.baseId}/structure` : null);
  if (!ways.length) {
    return <p className="notice-line" role="note">{rollup ? tr('Базы ещё не связаны. Добавьте в одну из них поле «Связь с базой», например «Клиент» в базе заказов: тогда здесь можно будет посчитать заказы клиента.') : tr('В этой базе нет поля «Связь с базой». Добавьте его, и отсюда можно будет показать любое поле выбранной строки, например телефон клиента.')}</p>;
  }
  const there = (data?.fields ?? []).filter((f) => f.id !== field.id && f.type !== 'secret');
  const all = [...there, ...SYSTEM_FIELDS];
  const fit = all.filter((f) => fitsRollup(rollup ? field.op : undefined, f));
  const of = all.find((f) => f.id === field.of);
  const money = rollup && field.op !== 'count' && of && kindOf(of) === 'money';
  const name = data?.name ?? '';
  const from = rollup ? tr('Из каких строк') : tr('Из какой строки');
  const error = (key: string) => errors[key] && <small className="form-error" role="alert">{errors[key]}</small>;
  const operate = (op: RollupOp) => onChange({ op, ...(op === 'count' || (of && !fitsRollup(op, of)) ? { of: undefined } : {}) });
  return (
    <div className="gather">
      <div className="input-field">
        <span>{from}</span>
        <Select label={from} value={way?.key ?? null} options={ways.map((w) => ({ value: w.key, label: w.label }))}
          onChange={(key) => { const w = ways.find((x) => x.key === key)!; onChange({ via: w.via, back: w.back || undefined, ...(w.baseId === way?.baseId ? {} : { of: undefined, by: undefined, where: undefined, into: undefined }) }); }} />
        {error('via')}
        {!rollup && <small className="hint">{tr('Если в этом поле выбрано несколько строк, берётся первая.')}</small>}
        {way?.back && <small className="hint">{tr('Те строки, у которых в этом поле выбрана строка этой базы.')}</small>}
      </div>
      {way && !data && <Loading />}
      {way && data && (
        <>
          <div className="field-pair">
            {rollup && (
              <div className="input-field">
                <span>{tr('Что посчитать')}</span>
                <Select label={tr('Что посчитать')} value={field.op ?? null} options={(Object.keys(ROLLUPS) as RollupOp[]).map((op) => ({ value: op, label: tr(ROLLUPS[op]) }))} onChange={operate} />
                {error('op')}
              </div>
            )}
            {(!rollup || field.op !== 'count') && (
              <div className="input-field">
                <span>{rollup ? tr('По какому полю') : tr('Какое поле показать')}</span>
                <Picker required label={tr('Поле базы «{base}»', { base: name })} value={of ? [of.id] : []} options={fit.map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => v && onChange({ of: v })} />
                {error('of')}
                {!fit.length && <small className="hint">{tr('В базе «{base}» нет подходящих полей: нужно число, деньги или дата', { base: name })}</small>}
              </div>
            )}
          </div>
          {field.op === 'last' && rollup && (
            <div className="input-field">
              <span>{tr('Какая строка последняя')}</span>
              <Picker label={tr('Какая строка последняя')} placeholder={tr('Созданная позже всех')} value={field.by && field.by !== '@created' ? [field.by] : []} options={there.filter((f) => ORDERED_TYPES.includes(kindOf(f))).map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => onChange({ by: v })} />
              {error('by')}
            </div>
          )}
          {money && (
            <div className="input-field">
              <span>{tr('В какой валюте показать')}</span>
              <Picker label={tr('В какой валюте показать')} placeholder={of.currencyField ? tr('В основной: {code}', { code: mainCurrency() ?? '…' }) : tr('Как в самом поле')} value={field.into ? [field.into] : []} options={currencyOptions()} match={matchCurrencies} onChange={([v]) => onChange({ into: v })} />
              {error('into')}
              <small className="hint">{tr('Суммы в других валютах пересчитываются по текущему курсу. Если курса нет, вместо суммы останется пусто.')}</small>
            </div>
          )}
          {rollup && (
            <div className="input-field">
              <span>{tr('Какие строки учитывать')}</span>
              <FilterEditor filter={field.where ?? everything} fields={all.filter((f) => f.type !== 'secret')} open={false} still={rollup} empty={tr('Учитываются все')} onChange={(where) => onChange({ where: where.items.length ? where : undefined })} />
              {error('where')}
            </div>
          )}
          <Toggle on={!!field.partial} onChange={(partial) => onChange({ partial: partial || undefined })}>
            {tr('Показывать и тем, кому в базе «{base}» открыта только часть строк', { base: name })}
          </Toggle>
          <p className="hint">{field.partial ? tr('Значение считается по всем строкам. По нему можно догадаться о строках, которые человеку не открыты. Кому база или нужное поле закрыты совсем, увидит прочерк.') : tr('Кому база «{base}» или нужное поле открыты не полностью, увидит прочерк. Менять это поле руками нельзя: система пересчитывает его сама.', { base: name })}</p>
        </>
      )}
    </div>
  );
}
