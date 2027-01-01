// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { Executor } from '@crm/shared/process';
import { approval, field, must, notify, starter, task, workdays } from '../../../seed/processes.ts';
import { def, kinds } from '../templates/common.ts';
import { book, type Recipe } from './book.ts';

const doer: Executor = { kind: 'ref', ref: 'data.er_who' };

/** Поручение запускают и другие процессы: проект, встреча. */
export const taskRecipes = (): Record<string, Recipe> => ({
  errand: {
    name: 'Поручение сотруднику', about: 'Просьба не забудется: у неё есть исполнитель и срок, а вы принимаете результат или возвращаете на доработку.', icon: 'clipboard-check', kind: 'work', every: true, words: 'задача попросить дело поставить задачу контроль',
    def: def({
      title: 'Поручение: {{data.er_what}}', form: [field('er_who', 'Кому', 'user', must), field('er_what', 'Что сделать', 'text', must), field('er_about', 'Подробности', 'long'), field('er_until', 'Срок', 'date'), field('er_files', 'Файлы', 'file')],
      steps: [
        { ...task('er_do', doer, 'выполняет поручение: {{data.er_what}}', workdays(1), [field('er_result', 'Что сделано', 'long', must), field('er_proof', 'Файлы с результатом', 'file')], { late: 'lead' }), due: { ref: 'data.er_until' } },
        approval('er_accept', starter, 'принимает результат', workdays(1), 'er_do'),
        notify('er_tell', doer, 'Поручение принято: {{data.er_what}}'),
      ],
    }),
  },
});
export const tasks = book('tasks', taskRecipes, {}, () => ({ kinds: kinds('work') }));
