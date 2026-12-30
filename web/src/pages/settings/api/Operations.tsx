// Описание операций простыми словами, примеры и проверка с выбранным ключом. Всё берётся с этого же сервера.
import { ChevronRight, FileJson } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { EXTRAS, LEVELS, type KeyView, type OperationView, type ScopeView } from '@crm/shared/operations';
import { api, ApiFail, useGet, useOnce } from '../../../app/api';
import { useMe } from '../../../app/session';
import { Dialog, Empty, Loading, Segmented, Select, Toggle } from '../../../ui/kit';
import { Code, Note, type KeysReply } from './parts';

/** find: чем ещё находится операция, словами всех языков. */
type Op = OperationView & { keys: string[]; find: string };
interface Schema {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  format?: string;
  default?: unknown;
  $ref?: string;
}

function typeText(s: Schema): string {
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((x) => JSON.stringify(x)).join(', ');
  const many = s.anyOf ?? s.oneOf ?? (Array.isArray(s.type) ? s.type.map((type) => ({ ...s, type })) : null);
  if (many) return [...new Set(many.map(typeText))].join(` ${tr('или')} `);
  if (s.type === 'array') return s.items && typeText(s.items) !== ANY() ? tr('список: {what}', { what: typeText(s.items) }) : tr('список');
  if (s.type === 'string') return s.format === 'date' ? tr('дата') : s.format === 'date-time' ? tr('дата и время') : tr('текст');
  return { number: tr('число'), integer: tr('целое число'), boolean: tr('да или нет'), object: tr('объект'), null: tr('пусто') }[s.type as string] ?? ANY();
}
const ANY = () => tr('любое значение');
/** Поля объекта, даже если он в списке или может быть пустым. */
const inner = (s: Schema): Schema | null => (s.properties ? s : s.items ? inner(s.items) : (s.anyOf ?? s.oneOf ?? []).map(inner).find((x) => x) ?? null);

function Shape({ schema, must }: { schema: Schema; must?: boolean }) {
  const object = inner(schema);
  if (!object?.properties) return null;
  return (
    <ul className="api-shape">
      {Object.entries(object.properties).map(([name, s]) => (
        <li key={name}>
          <code>{name}</code> <small>{typeText(s)}{must && object.required?.includes(name) && <b>, {tr('обязательно')}</b>}</small>
          {s.description && <p>{s.description}</p>}
          <Shape schema={s} must={must} />
        </li>
      ))}
    </ul>
  );
}

type Tongue = 'curl' | 'js';
/** Пример с базой и процессом, которые в этой системе есть. */
function local(op: Op, scopes: ScopeView[]): Op {
  const put = (key: string, scope: string) => {
    const list = scopes.find((s) => s.id === scope)?.objects;
    return list?.length && typeof op.example[key] === 'string' && !list.some((o) => o.name === op.example[key]) ? { [key]: list[0].name } : {};
  };
  return { ...op, example: { ...op.example, ...put('base', 'bases'), ...put('process', 'processes') } };
}
function example(op: Op, lang: Tongue): string {
  const url = `${location.origin}/api/v1/${op.id}`;
  const body = JSON.stringify(op.example, null, 2);
  if (lang === 'curl') {
    return [`curl -X POST '${url}'`, `  -H "Authorization: Bearer $CRM_KEY"`, `  -H 'Content-Type: application/json'`, ...(op.kind === 'read' ? [] : [`  -H 'Idempotency-Key: order-1001'`]), `  -d '${body.replaceAll("'", `'\\''`)}'`].join(' \\\n');
  }
  return `const reply = await fetch('${url}', {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.CRM_KEY}\`,
    'Content-Type': 'application/json',${op.kind === 'read' ? '' : "\n    'Idempotency-Key': 'order-1001',"}
  },
  body: JSON.stringify(${body.replaceAll('\n', '\n  ')}),
});
const data = await reply.json();
if (!reply.ok) throw new Error(data.error.message);`;
}

function Try({ op, keys }: { op: Op; keys: KeyView[] }) {
  const able = keys.filter((k) => op.keys.includes(k.id));
  const [key, setKey] = useState<string | null>(able[0]?.id ?? null);
  const [text, setText] = useState(() => JSON.stringify(op.example, null, 2));
  const once = useOnce((what: () => Promise<void>) => what());
  const [dry, setDry] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: true; text: string; dry: boolean } | { ok: false; text: string; fields: [string, string][] } | null>(null);
  if (!able.length) return <p className="hint">{keys.length ? tr('Ни одному из ваших ключей эта операция не разрешена. Откройте её в разрешениях ключа.') : tr('Чтобы попробовать, создайте ключ на вкладке «Ключи».')}</p>;
  const run = async () => {
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      setResult({ ok: false, text: tr('Это не JSON: проверьте кавычки, запятые и скобки'), fields: [] });
      return;
    }
    setBusy(true);
    try {
      const only = dry && op.kind !== 'read';
      const r = await api.post<{ output: unknown }>(`/keys/${key}/try`, { operation: op.id, input, dry: only });
      setResult({ ok: true, text: JSON.stringify(r.output, null, 2), dry: only });
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiFail ? e.message : String(e), fields: e instanceof ApiFail ? Object.entries(e.fields) : [] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form">
      <div className="input-field"><span>{tr('Ключ')}</span><Select label={tr('Ключ')} value={key} options={able.map((k) => ({ value: k.id, label: k.name }))} onChange={setKey} /></div>
      <label className="input-field"><span>{tr('Запрос')}</span><textarea className="input api-json" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} /></label>
      {op.kind !== 'read' && <Toggle on={dry} onChange={setDry}>{tr('Только проверить, ничего не записывать')}</Toggle>}
      {op.kind !== 'read' && !dry && <Note kind="warn">{tr('Операция выполнится по-настоящему, как если бы её вызвала программа.')}</Note>}
      <div><button type="button" className="btn primary" disabled={busy || !key} onClick={() => void once(run)}>{busy ? tr('Выполняем…') : tr('Попробовать')}</button></div>
      {result && !result.ok && (
        <div role="alert"><Note kind="danger">{result.text}{result.fields.length > 0 && <ul>{result.fields.map(([k, v]) => <li key={k}><code>{k}</code>: {v}</li>)}</ul>}</Note></div>
      )}
      {result?.ok && (
        <div className="input-field" role="status">
          <span>{result.dry ? tr('Ответ. Ничего не записано, это была проверка') : tr('Ответ')}</span>
          <Code label={tr('Ответ')} text={result.text} />
        </div>
      )}
    </div>
  );
}

function OperationCard({ op, keys, scopes }: { op: Op; keys: KeyView[]; scopes: ScopeView[] }) {
  const [lang, setLang] = useState<Tongue>('curl');
  return (
    <div className="api-card">
      <p>{op.about}</p>
      <p className="hint">
        {op.scopes.length ? tr('Нужно разрешение «{scope}: {level}».', { scope: op.scopes.map((id) => scopes.find((s) => s.id === id)?.name ?? id).join(` ${tr('или')} `), level: tr(LEVELS[op.kind]).toLowerCase() }) : tr('Доступно любому ключу.')}
        {op.extra && <> {tr('И отдельное разрешение «{name}».', { name: tr(EXTRAS[op.extra].name) })}</>}
      </p>
      <section className="card-block api-block">
        <h3>{tr('Попробовать')}</h3>
        <Try op={op} keys={keys} />
      </section>
      <section className="card-block api-block">
        <div className="api-head"><h3>{tr('Пример')}</h3><Segmented<Tongue> label={tr('Язык примера')} value={lang} onChange={setLang} options={[{ value: 'curl', label: 'curl' }, { value: 'js', label: 'JavaScript' }]} /></div>
        <Code label={tr('Пример')} text={example(op, lang)} />
        <p className="hint">{tr('CRM_KEY: ваш ключ. Держите его в настройках программы, а не в её коде.')}{op.kind !== 'read' && <> {tr('Idempotency-Key: свой номер для каждого действия. Если связь оборвалась, повторите запрос с тем же номером, и второй раз действие не выполнится.')}</>}</p>
      </section>
      <section className="card-block api-block">
        <h3>{tr('Что передать')}</h3>
        {inner(op.input as Schema)?.properties && Object.keys(inner(op.input as Schema)!.properties!).length ? <Shape schema={op.input as Schema} must /> : <p className="hint">{tr('Ничего: достаточно пустого объекта {}')}</p>}
      </section>
      <section className="card-block api-block">
        <h3>{tr('Что вернётся')}</h3>
        <Shape schema={op.output as Schema} />
      </section>
    </div>
  );
}

export function Operations() {
  const me = useMe();
  const { data, error } = useGet<Op[]>('/keys/operations');
  const { data: reply } = useGet<KeysReply>('/keys');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <Empty title={tr('Операции не загрузились')} text={error.message} />;
  if (!data || !reply) return <Loading />;
  const words = search.trim().toLowerCase();
  const list = data.filter((op) => !words || `${op.id} ${op.title} ${op.about} ${op.find}`.toLowerCase().includes(words));
  const groups = [{ id: '', name: tr('Общее') }, ...reply.scopes].map((s) => ({ ...s, list: list.filter((op) => (op.scopes[0] ?? '') === s.id) })).filter((g) => g.list.length);
  const op = data.find((x) => x.id === open);
  return (
    <>
      <div className="api-intro">
        <p>{tr('Здесь всё, что может сделать с системой другая программа. Каждая операция вызывается одинаково: запрос POST на её адрес, ключ в заголовке, данные в JSON.')}</p>
        <Code label={tr('Адрес операций')} text={`${location.origin}/api/v1/`} />
        <p className="hint">{tr('Названия баз, процессов и вариантов списка можно писать словами, как на экране. Имена операций и их поля не меняются.')}</p>
        <a className="link" href="/api/v1/openapi.json" target="_blank" rel="noreferrer"><FileJson size={15} /> {tr('Полное описание для программ (OpenAPI 3.1)')}</a>
      </div>
      <input type="search" className="input api-search" aria-label={tr('Найти операцию')} placeholder={tr('Найти операцию')} value={search} onChange={(e) => setSearch(e.target.value)} />
      {groups.map((g) => (
        <section key={g.id} className="api-group">
          <h2>{g.name}</h2>
          <div className="panel">
            {g.list.map((x) => (
              <button key={x.id} type="button" className="plain-row api-op" onClick={() => setOpen(x.id)}>
                <span><b>{x.title}</b><small>{x.about}</small></span>
                <code>{x.id}</code>
                <ChevronRight size={16} />
              </button>
            ))}
          </div>
        </section>
      ))}
      {!groups.length && <Empty title={tr('Ничего не нашлось')} text={tr('Попробуйте другое слово.')} />}
      <Dialog side wide open={!!op} onOpenChange={(o) => !o && setOpen(null)} title={op?.title ?? ''}>
        {op && <OperationCard key={op.id} op={local(op, reply.scopes)} scopes={reply.scopes} keys={reply.keys.filter((k) => k.state === 'active' && k.ownerId === me.id)} />}
      </Dialog>
    </>
  );
}
