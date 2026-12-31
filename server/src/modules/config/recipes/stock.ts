// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import { approval, field, money, must, ref, starter, task, workdays } from '../../../seed/processes.ts';
import { categories, def, kinds, roles } from '../templates/common.ts';
import { ACCOUNT, CORE, role } from '../templates/kit.ts';
import { book } from './book.ts';

export const stock = book('stock', () => ({
  purchase: {
    name: 'Закупка товара', about: 'Заявка на закупку: управляющий согласует, расход попадает в финансы.', icon: 'package', kind: 'supply', words: 'купить поставщик снабжение материалы заказать накладная',
    def: def({
      title: 'Закупка: {{data.pu_what}}', form: [field('pu_what', 'Что закупаем', 'text', must), field('pu_sum', 'Сумма', 'money', must), field('pu_who', 'У кого', 'text'), field('pu_bill', 'Счёт⟨документ⟩', 'file')],
      steps: [
        approval('pu_ok', role('owner'), 'согласует закупку на {{data.pu_sum}}', workdays(1)),
        task('pu_get', starter, 'оплачивает и принимает товар', workdays(5), [field('pu_doc', 'Накладная', 'file')]),
        money('pu_money', 'expense', 'categories.purchases', ACCOUNT, ref('data.pu_sum'), 'Закупка: {{data.pu_what}}'),
      ],
    }),
  },
}), {}, () => ({ accounts: CORE.accounts, categories: categories('purchases'), kinds: kinds('supply'), roles: roles('owner') }));
