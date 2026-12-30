// Кнопка «Заполнить по номеру» в форме строки. Функция возвращает { set }: значения встают в поля, а сохраняет их человек.
const API = 'https://companies.example.com/v1/companies';

const WORDS = {
  ru: { short: 'Сначала впишите номер компании целиком', none: 'Компании с таким номером в справочнике нет', down: 'Справочник сейчас не отвечает. Попробуйте позже', found: (name: string) => `Нашли: ${name}`, key: 'Справочник не принял ключ', fine: 'Справочник отвечает', broken: (status: number) => `Справочник ответил ошибкой ${status}` },
  en: { short: 'Enter the full company number first', none: 'The registry has no company with this number', down: 'The registry is not responding. Try again later', found: (name: string) => `Found: ${name}`, key: 'The registry did not accept the key', fine: 'The registry is responding', broken: (status: number) => `The registry answered with error ${status}` },
};
/** crm.lang это язык того, кто нажал кнопку. */
const t = crm.lang === 'ru' ? WORDS.ru : WORDS.en;

interface Company {
  name: string;
  address?: string;
  director?: string;
}
// crm.secrets.use возвращает не сам ключ, а метку: настоящее значение подставит сервер, и только для разрешённого адреса.
const ask = (path: string) => crm.fetch(`${API}${path}`, { headers: { authorization: `Bearer ${crm.secrets.use('key')}` } });

export async function fill({ values }: ButtonInput): Promise<PageAnswer> {
  const { number, title, address, director } = crm.settings;
  const digits = String(values?.[number] ?? '').replace(/\D/g, '');
  if (digits.length < 9) throw new Error(t.short);
  const r = await ask(`/${digits}`);
  // Ошибку, которую бросает сам модуль, человек увидит дословно.
  if (r.status === 404) throw new Error(t.none);
  if (!r.ok) throw new Error(t.down);
  const company = r.json() as Company;
  const set: Record<string, unknown> = { [title]: company.name };
  if (address && company.address) set[address] = company.address;
  if (director && company.director) set[director] = company.director;
  return { set, message: t.found(company.name) };
}

export async function check() {
  const r = await ask('?limit=1');
  if (r.status === 401 || r.status === 403) return { ok: false, text: t.key };
  return r.ok ? { ok: true, text: t.fine } : { ok: false, text: t.broken(r.status) };
}
