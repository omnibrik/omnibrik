// Текст документа Word в отдельном потоке: файл прислал чужой человек, и внутри архива может оказаться что угодно размера.
import { readFileSync } from 'node:fs';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { TemplateHandler } from 'easy-template-x';
import { bad } from '../../core/errors.ts';

export function readDocx(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { docx: path }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const broken = () => fail(bad('Документ Word не удалось прочитать. Сохраните его как PDF'));
    const timer = setTimeout(() => void worker.terminate().then(broken), 30_000);
    worker.once('message', (text: string | null) => (text === null ? broken() : done(text)));
    worker.once('error', broken);
    worker.once('exit', () => clearTimeout(timer));
  });
}

if (!isMainThread && workerData?.docx) {
  try {
    parentPort!.postMessage(await new TemplateHandler().getText(readFileSync(workerData.docx as string)));
  } catch {
    parentPort!.postMessage(null);
  }
}
