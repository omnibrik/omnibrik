// Откат шаблона у компании, которая уже вела свои базы: уходит всё, что он принёс, а своё остаётся как было. Шаблоны тут же сменяют
// друг друга: поставили, откатили, выбрали другой.
import type { ConfigDoc } from '@crm/shared/config/doc';
import { cleanUndo, shown } from './config-kit.ts';

/** Базы, которые есть почти у каждого: названы как в шаблонах, а поля и варианты свои. */
const OWN: ConfigDoc = { version: 1, name: 'Своя компания', parts: {
  bases: {
    moi_klienty: { name: 'Клиенты', fields: { mk_name: { name: 'Имя', type: 'text' }, mk_phone: { name: 'Телефон', type: 'phone' }, mk_city: { name: 'Город', type: 'text' } } },
    moi_oplaty: { name: 'Оплаты', fields: { mo_what: { name: 'За что', type: 'text' }, mo_sum: { name: 'Сумма', type: 'money' }, mo_status: { name: 'Статус', type: 'list', options: [{ id: 'zhdem', label: 'Ждём' }, { id: 'oplacheno', label: 'Оплачено' }] }, mo_client: { name: 'Клиент', type: 'link', base: 'bases.moi_klienty' } } },
    moi_tovary: { name: 'Товары', fields: { mt_name: { name: 'Название', type: 'text' }, mt_price: { name: 'Цена', type: 'money' } } },
    moi_uslugi: { name: 'Услуги', fields: { mu_name: { name: 'Название', type: 'text' }, mu_price: { name: 'Стоимость', type: 'money' } } },
  },
  roles: { moy_master: { name: 'Мастер', about: 'Свой мастер' } },
} };
cleanUndo('у компании со своими базами шаблон уходит без следа, и на его место встаёт другой', shown, OWN);
