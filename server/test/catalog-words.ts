// Обычные запросы к каталогу бизнесов: что человек пишет и какое дело он ждёт первым. Несколько дел через запятую: первыми стоят они все, порядок между ними не важен.
export const QUERIES: [query: string, want: string | string[]][] = [
  // По-русски
  ['сто', 'auto'], ['автосервис', 'auto'], ['шиномонтаж', 'auto'], ['автомойка', 'auto'], ['ремонт машин', 'auto'], ['детейлинг', 'auto'],
  ['продажи', 'sales'], ['отдел продаж', 'sales'], ['crm для продаж', 'sales'], ['сделки', 'sales'],
  ['магазин', 'shop'], ['интернет-магазин', 'shop'], ['торты на заказ', 'shop'], ['цветы', 'shop'], ['оптом', 'wholesale'], ['поставщик', 'wholesale'],
  ['аренда', ['rent', 'rental', 'stay']], ['прокат', 'rental'], ['аренда инструмента', 'rental'], ['сдаю квартиру', 'rent'], ['квартира посуточно', 'stay'], ['отель', 'stay'], ['гостиница', 'stay'], ['баня', 'stay'], ['риелтор', 'realty'], ['агентство недвижимости', 'realty'],
  ['ремонт обуви', 'service_center'], ['ремонт телефонов', 'service_center'], ['ремонт стиральных машин', 'service_center'], ['ремонт', ['repair', 'service_center', 'auto']], ['ремонт квартир', 'repair'], ['стройка', 'repair'], ['мебель на заказ', 'custom_made'], ['окна', 'custom_made'], ['ателье', 'custom_made'],
  ['уборка', 'field_service'], ['сантехник', 'field_service'], ['муж на час', 'field_service'], ['грузоперевозки', 'logistics'], ['доставка', ['logistics', 'shop']], ['переезды', 'logistics'], ['запись клиентов', ['salon', 'solo_practice']], ['онлайн-запись', ['salon', 'solo_practice']],
  ['салон красоты', 'salon'], ['маникюр', 'salon'], ['парикмахерская', 'salon'], ['массаж', 'salon'], ['тату', 'salon'], ['фитнес', 'fitness'], ['йога', 'fitness'], ['танцы', 'fitness'],
  ['стоматология', 'dentistry'], ['стом', 'dentistry'], ['зубы', 'dentistry'], ['клиника', 'clinic'], ['врач', 'clinic'], ['ветеринар', 'vet'], ['груминг', 'vet'],
  ['школа', ['school', 'online_school']], ['английский язык', 'school'], ['детский центр', 'school'], ['онлайн курсы', 'online_school'], ['репетитор', 'solo_practice'], ['психолог', 'solo_practice'],
  ['дизайн студия', 'agency'], ['разработка сайтов', 'agency'], ['бухгалтерия', 'accounting'], ['юрист', 'law'], ['подбор персонала', 'recruitment'], ['страхование', 'insurance'], ['обмен валют', 'exchange'],
  ['туры', 'travel'], ['свадьба', 'events'], ['фотограф', 'photo'], ['склад', 'stock'], ['подписка', 'client_subs'], ['рассылка', 'mailing'], ['зарплата', 'payouts'], ['договор', 'documents'], ['личные дела', 'solo'], ['команда тестирования', 'testing-sales'],
  // На английском
  ['car service', 'auto'], ['tire shop', 'auto'], ['car wash', 'auto'], ['sales', 'sales'], ['sales team', 'sales'], ['deals', 'sales'], ['shop', 'shop'], ['online store', 'shop'], ['flowers', 'shop'], ['cakes', 'shop'], ['wholesale', 'wholesale'],
  ['rental', ['rental', 'rent', 'stay']], ['tool rental', 'rental'], ['car rental', 'rental'], ['bike rental', 'rental'], ['landlord', 'rent'], ['property management', 'rent'], ['hotel', 'stay'], ['guest house', 'stay'], ['real estate', 'realty'], ['realtor', 'realty'],
  ['shoe repair', 'service_center'], ['phone repair', 'service_center'], ['home renovation', 'repair'], ['construction', 'repair'], ['custom furniture', 'custom_made'], ['windows', 'custom_made'], ['cleaning', 'field_service'], ['plumber', 'field_service'], ['trucking', 'logistics'], ['freight', 'logistics'], ['client booking', ['salon', 'solo_practice']],
  ['beauty salon', 'salon'], ['nails', 'salon'], ['barbershop', 'salon'], ['massage', 'salon'], ['gym', 'fitness'], ['yoga', 'fitness'], ['dance studio', 'fitness'], ['dentist', 'dentistry'], ['clinic', 'clinic'], ['doctor', 'clinic'], ['vet', 'vet'],
  ['language school', 'school'], ['driving school', 'school'], ['online course', 'online_school'], ['tutor', 'solo_practice'], ['therapist', 'solo_practice'], ['marketing agency', 'agency'], ['web development', 'agency'], ['bookkeeping', 'accounting'], ['lawyer', 'law'], ['recruiting', 'recruitment'], ['insurance', 'insurance'], ['currency exchange', 'exchange'],
  ['travel agency', 'travel'], ['wedding', 'events'], ['photographer', 'photo'], ['warehouse', 'stock'], ['subscriptions', 'client_subs'], ['newsletter', 'mailing'], ['payroll', 'payouts'], ['contracts', 'documents'], ['freelancer', 'solo'],
];
