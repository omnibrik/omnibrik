// Второй процесс сервера для теста: читает тот же ящик той же базы. Запуск: node mail-reader.ts <база> <ящик>. Работает, пока открыт его ввод.
import { config, databaseUrl } from '../src/config.ts';
import { connect } from '../src/db.ts';
import { closeRead, readBox } from '../src/modules/mail/read.ts';
import { openChannel } from '../src/modules/mail/send.ts';

const [name, box] = process.argv.slice(2);
config.innerHosts.push('127.0.0.1');
const sql = connect(databaseUrl(name), 3);
openChannel(sql);
let taken = 0;
let open = true;
process.stdin.on('end', () => (open = false)).resume();
process.stdout.write('готов\n');
while (open) {
  taken += (await readBox(sql, box)) ?? 0;
  await new Promise((done) => setTimeout(done, 5));
}
await closeRead();
await sql.end({ timeout: 2 });
process.stdout.write(`разобрано ${taken}\n`);
process.exit(0);
