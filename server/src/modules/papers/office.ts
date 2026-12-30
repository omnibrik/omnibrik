// PDF из чужого файла Word делает LibreOffice, если он стоит на сервере. Без него система честно отдаёт только Word.
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tr } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { PaperError } from './sheet.ts';

const PLACES = ['/usr/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/libreoffice', '/opt/libreoffice/program/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice', 'C:/Program Files/LibreOffice/program/soffice.exe'];
const LIMIT = 90_000;
let found: Promise<string | null> | undefined;
/** Путь к LibreOffice. null: его нет. */
export const findOffice = (): Promise<string | null> => (found ??= (async () => {
  for (const path of config.office ? [config.office] : PLACES) if (await access(path).then(() => true, () => false)) return path;
  return null;
})());

let last: Promise<unknown> = Promise.resolve();
/** По одному файлу за раз: каждый запуск занимает сотни мегабайт. */
export function wordToPdf(file: Buffer): Promise<Buffer> {
  const mine = last.then(() => convert(file));
  last = mine.catch(() => undefined);
  return mine;
}
async function convert(file: Buffer): Promise<Buffer> {
  const office = await findOffice();
  if (!office) throw new PaperError(tr('На сервере нет LibreOffice, поэтому сделать PDF из своего файла Word нельзя'));
  // Свой пустой профиль: ни макросов, ни настроек, ни недавних файлов сервера.
  const dir = await mkdtemp(join(tmpdir(), 'crm-paper-'));
  try {
    await mkdir(join(dir, 'home'));
    await writeFile(join(dir, 'in.docx'), file);
    await new Promise<void>((done, fail) => {
      const keep = ['PATH', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'LANG', 'ProgramFiles'];
      const child = spawn(office, ['--headless', '--norestore', '--nologo', '--nodefault', '--nolockcheck', `-env:UserInstallation=${pathToFileURL(join(dir, 'home')).href}`, '--convert-to', 'pdf:writer_pdf_Export', '--outdir', dir, join(dir, 'in.docx')],
        { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32', env: { ...Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))), HOME: dir, TEMP: dir, TMP: dir, TMPDIR: dir } });
      const timer = setTimeout(() => {
        // LibreOffice запускает второй процесс, поэтому останавливаем их вместе.
        if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
        else try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* Уже закончил. */ }
        fail(new PaperError(tr('LibreOffice не успел сделать PDF за полторы минуты. Упростите файл Word')));
      }, LIMIT);
      child.once('error', (e) => { clearTimeout(timer); fail(e); });
      child.once('exit', () => { clearTimeout(timer); done(); });
    });
    return await readFile(join(dir, 'in.pdf')).catch(() => { throw new PaperError(tr('LibreOffice не смог прочитать этот файл Word. Откройте его в Word и сохраните заново')); });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}
