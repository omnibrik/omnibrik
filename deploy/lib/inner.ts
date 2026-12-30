// Команда программы (server/src/modules/system/inner.ts) от пользователя CRM и в стороне от сети: outside-lock обрывает любое соединение наружу.
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tr, type Phrase } from '@crm/shared/i18n';
import { AppError } from '../../server/src/core/errors.ts';
import type { Held } from './hands.ts';

export interface InnerCall {
  /** Папка программы и её Node. */
  program: string;
  node: string;
  /** Пользователь CRM. Пусто: тот же, кто зовёт. */
  who: { uid?: number; gid?: number };
  env: NodeJS.ProcessEnv;
  args: string[];
  /** Что подать на ввод. null: ввод остаётся открытым, его закроет тот, кто зовёт. */
  input?: string | null;
}
export function inner(o: InnerCall) {
  const child = spawn(o.node, ['--import', pathToFileURL(`${o.program}/server/src/core/outside-lock.ts`).href, `${o.program}/server/src/modules/system/inner.ts`, ...o.args], {
    ...o.who, cwd: o.program, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: { ...o.env, CRM_PROCESSES: '1', CRM_DB_POOL: '4', CRM_SANDBOX: o.args[0] === 'reset' ? '' : '1' },
  });
  child.stdin.on('error', () => {});
  if (o.input !== null) child.stdin.end(o.input ?? '');
  let out = '';
  const answer = new Promise<any>((done, fail) => {
    child.stdout.setEncoding('utf8').on('data', (x: string) => {
      out += x;
      const m = /^@crm (.*)\n/m.exec(out);
      if (!m) return;
      const r = JSON.parse(m[1]) as { error?: Phrase };
      if (!r?.error) return done(r);
      const e = new AppError(400, 'inner', tr(r.error.text, r.error.params));
      e.phrase = r.error;
      fail(e);
    });
    child.on('error', fail).on('close', (code) => fail(new Error(`${o.args[0]}: программа закончилась с кодом ${code}`)));
  });
  answer.catch(() => {});
  const gone = new Promise<void>((done) => child.on('close', () => done()));
  return { child, answer, gone };
}
export async function runInner<T>(o: InnerCall): Promise<T> {
  const r = inner(o);
  const out = (await r.answer) as T;
  await r.gone;
  return out;
}
/** Замер вместе со снимком базы, который живёт, пока его держат. */
export async function holdInner(o: Omit<InnerCall, 'args' | 'input'>): Promise<Held> {
  const r = inner({ ...o, args: ['measure', '--hold'], input: null });
  const out = (await r.answer) as Omit<Held, 'release'>;
  return {
    ...out,
    async release() {
      r.child.stdin.end();
      await r.gone;
    },
  };
}
