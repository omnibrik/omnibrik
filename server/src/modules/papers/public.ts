// Страница клиента: документ по личной ссылке, код и ответ. Входа в CRM у него нет, поэтому каждое обращение ограничено по частоте.
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ConsentPage } from '@crm/shared/papers';
import { bad, missing } from '../../core/errors.ts';
import { inLang } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { filesDir } from '../bases/files.ts';
import { guard } from '../engine/public.ts';
import { atomic, Run } from '../engine/run.ts';
import { checkConsent, companyName, contactText, findConsent, recordAnswer, sendConsentCode } from './consent.ts';
import { sheetWith } from './queue.ts';
import { consentDone } from './step.ts';

const token = z.string().regex(/^[\w-]{20,100}$/);
const tokenOf = (req: FastifyRequest): string => {
  const t = token.safeParse((req.params as { token?: string }).token);
  if (!t.success) throw missing('Ссылка не работает. Проверьте, что скопировали её целиком');
  return t.data;
};

export default async function publicPages(app: FastifyInstance) {
  const { sql } = app;
  const open = (perIp: number, perToken: number, kind: string) => ({ config: { public: true }, preHandler: guard(kind, perIp, perToken) });

  app.get('/agree/:token', open(60, 60, 'agree'), async (req): Promise<ConsentPage> => {
    const link = tokenOf(req);
    const { c, d, live, state } = await findConsent(sql, link);
    if (live && !c.opened_at) await sql`update document_consents set opened_at = now() where id = ${c.id} and opened_at is null`;
    const shown = live || state === 'agreed';
    return {
      state, late: c.state === 'open' && !live, company: await companyName(sql, d), title: shown ? d.title : '', file: shown ? `/api/agree/${link}/file` : null, sheet: c.sheet_id && state === 'agreed' ? `/api/agree/${link}/sheet` : null,
      print: shown ? c.hash.toString('hex') : '', contact: live ? await inLang(d.lang, () => contactText(sql, c)) : '', answeredAt: state === 'agreed' || state === 'refused' ? (c.answered_at?.toISOString() ?? null) : null, lang: d.lang,
    };
  });

  async function send(db: Db, reply: FastifyReply, fileId: string | null): Promise<FastifyReply> {
    const [f] = fileId ? await db<{ name: string; path: string; size: number }[]>`select name, path, size from files where id = ${fileId}` : [];
    if (!f) throw missing('Файла больше нет');
    return reply.header('content-type', 'application/pdf').header('content-length', f.size).header('content-disposition', `inline; filename="document.pdf"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`)
      .header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'").send(createReadStream(resolve(filesDir(), f.path)));
  }
  app.get('/agree/:token/file', open(60, 30, 'agree-file'), async (req, reply) => {
    const { d, live, state } = await findConsent(sql, tokenOf(req));
    if (!live && state !== 'agreed') throw missing('Документ по этой ссылке больше не открывается');
    return send(sql, reply, d.pdf_id);
  });
  app.get('/agree/:token/sheet', open(60, 30, 'agree-file'), async (req, reply) => {
    const { c, state } = await findConsent(sql, tokenOf(req));
    if (state !== 'agreed') throw missing('Отметки о согласии нет');
    return send(sql, reply, c.sheet_id);
  });

  app.post('/agree/:token/code', open(20, 5, 'agree-code'), async (req) => {
    await sendConsentCode(sql, tokenOf(req));
    return { ok: true };
  });

  app.post('/agree/:token', open(30, 10, 'agree-answer'), async (req) => {
    const link = tokenOf(req);
    const b = read(z.object({ agree: z.boolean(), code: z.string().trim().max(20).default(''), note: z.string().trim().max(2000).default('') }), req.body);
    if (b.agree) {
      if (!/^\d{6}$/.test(b.code)) throw bad('Введите шесть цифр кода', { code: 'Нужно шесть цифр' });
      await checkConsent(sql, link, b.code);
    }
    const { id } = await atomic(sql, async (tx) => {
      const { c: before, d: doc } = await findConsent(tx, link);
      // Замок заявки берётся первым, как и везде: иначе ответ клиента и таймер ждали бы друг друга.
      const run = before.waits && doc.request_id ? await Run.load(tx, doc.request_id) : null;
      const { c, d } = await recordAnswer(tx, link, { agree: b.agree, note: b.agree ? '' : b.note, ip: req.ip, agent: String(req.headers['user-agent'] ?? '') });
      const at = run?.token(d.step_id!, d.visit!);
      const step = run?.open && at?.wait === 'consent' ? run.step(d.step_id!) : null;
      if (run && at && step?.kind === 'paper') {
        run.state.autos = 0;
        await run.guard(at, () => consentDone(run, run.token(d.step_id!, d.visit!)!, step, b.agree, c.note));
        await run.go();
      }
      return c;
    });
    // Лист с отметкой собирается сразу. Не вышло сейчас: его соберёт очередь.
    if (b.agree) await sheetWith(sql, id);
    return { ok: true };
  });
}
