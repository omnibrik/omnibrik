// Ещё один процесс для messengers-numbers.test.ts.
//   second <база> <папка службы>   второй процесс той же CRM: держит сокет, если его никто не держит
//   copy                           другая CRM на этом же сервере: своя база, свой мост и такой же номер
import { config, databaseUrl } from '../src/config.ts';
import { connect } from '../src/db.ts';
import { openNumbers } from '../src/modules/messengers/channel.ts';
import { messengersTick } from '../src/modules/messengers/serve.ts';
import { testApp } from './helpers.ts';
import { settle } from './channels-kit.ts';
import { connectNumber, FakeBridge } from './messengers-kit.ts';

const [mode, base, dir] = process.argv.slice(2);
if (mode === 'second') {
  config.systemDir = dir;
  const sql = connect(databaseUrl(base), 4);
  openNumbers(sql);
  setInterval(() => void messengersTick(sql).catch(() => {}), 50);
} else {
  const b = new FakeBridge();
  b.install();
  await b.start();
  const t = await testApp();
  await settle(t);
  await connectNumber(t, b, 'Другая компания', '70000000001');
  await b.says('70000000001', { chat: '77770000009@s.whatsapp.net', name: 'Чужой клиент', text: 'Для другой компании' });
  const [n] = await t.sql`select (select count(*) from dialogs)::int as dialogs, (select string_agg(text, '|') from client_messages) as texts`;
  console.log(JSON.stringify(n));
  await t.close();
  await b.remove();
  process.exit(0);
}
