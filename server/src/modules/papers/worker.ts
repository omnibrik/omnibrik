// Поток, который собирает файлы. Чужой файл Word или огромная таблица не остановят остальную работу: у потока свой предел памяти и времени.
import { parentPort } from 'node:worker_threads';
import type { Lang } from '@crm/shared/i18n';
import { tr } from '@crm/shared/i18n';
import { inLang } from '../../core/lang.ts';
import { fillDocx, findTags } from './docx.ts';
import { sheetPdf } from './pdf.ts';
import { PaperError, type Answer, type Job, type Made, type Tags } from './sheet.ts';
import { sheetWord } from './word.ts';

async function work(job: Job): Promise<Made | Tags> {
  switch (job.kind) {
    case 'tags': return findTags(Buffer.from(job.file));
    case 'fill': return { word: await fillDocx(Buffer.from(job.file), job.data) };
    case 'sheet': return { ...(job.pdf ? await sheetPdf(job.sheet, job.pictures) : {}), ...(job.word ? { word: await sheetWord(job.sheet, job.pictures) } : {}) };
  }
}
parentPort?.on('message', async ({ id, job, lang }: { id: number; job: Job; lang: Lang }) => {
  let answer: Answer;
  try {
    answer = { id, made: await inLang(lang, () => work(job)) };
  } catch (e) {
    if (!(e instanceof PaperError)) console.error(tr('Документ не собрался:'), e);
    answer = { id, error: e instanceof PaperError ? e.message : null };
  }
  parentPort!.postMessage(answer);
});
