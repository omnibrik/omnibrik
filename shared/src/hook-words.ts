// Весь файл без перевода: это слова из чужих сообщений и названий полей, по ним узнают смысл значения.
/** Слова, по которым узнают смысл. Русские и английские, без окончаний тоже: сервисы называют поля по-разному. */
export const CONCEPTS: Record<string, string[]> = {
  phone: ['phone', 'tel', 'telephone', 'mobile', 'cell', 'msisdn', 'whatsapp', 'телефон', 'тел', 'мобильный', 'phonenumber'],
  email: ['email', 'mail', 'почта', 'имейл', 'емейл'],
  first: ['firstname', 'givenname'],
  last: ['lastname', 'surname', 'familyname', 'фамилия'],
  name: ['name', 'fullname', 'fio', 'имя', 'фио', 'зовут', 'displayname'],
  client: ['client', 'customer', 'buyer', 'contact', 'payer', 'user', 'lead', 'recipient', 'клиент', 'покупатель', 'заказчик', 'плательщик', 'получатель', 'контакт', 'гость'],
  amount: ['amount', 'sum', 'total', 'price', 'cost', 'budget', 'subtotal', 'сумма', 'итого', 'стоимость', 'цена', 'бюджет', 'оплачено'],
  currency: ['currency', 'валюта'],
  comment: ['comment', 'message', 'note', 'notes', 'text', 'description', 'comments', 'комментарий', 'сообщение', 'примечание', 'описание', 'пожелания', 'вопрос', 'текст'],
  number: ['order', 'number', 'no', 'id', 'invoice', 'номер', 'заказ', 'заказа', 'счет', 'счета', 'ordernumber', 'orderid'],
  date: ['date', 'time', 'created', 'at', 'when', 'datetime', 'timestamp', 'updated', 'paid', 'дата', 'время', 'когда', 'создан', 'день', 'birthday', 'dob'],
  address: ['address', 'street', 'адрес', 'улица'],
  city: ['city', 'town', 'город'],
  country: ['country', 'страна'],
  url: ['url', 'link', 'href', 'website', 'site', 'page', 'ссылка', 'сайт', 'страница'],
  product: ['product', 'item', 'items', 'title', 'goods', 'sku', 'service', 'товар', 'товары', 'услуга', 'позиция', 'состав', 'название'],
  quantity: ['quantity', 'qty', 'count', 'количество', 'штук'],
  status: ['status', 'state', 'stage', 'статус', 'состояние', 'этап'],
  source: ['source', 'referrer', 'utmsource', 'channel', 'источник', 'канал', 'откуда'],
  company: ['company', 'organization', 'компания', 'организация', 'фирма'],
};
/** Так называют сам номер, а не внутренний id. */
export const NUMBER_WORDS = ['number', 'no', 'номер', 'ordernumber', 'номерзаказа'];
/** Артикул и код товара: людям понятнее название. */
export const CODE_WORDS = ['sku', 'code', 'barcode', 'article', 'vendorcode', 'артикул', 'код', 'штрихкод'];
/** По этим словам номер заказа отличают от номера покупателя. */
export const ORDER_WORDS = ['order', 'number', 'invoice', 'заказ', 'номер'];
