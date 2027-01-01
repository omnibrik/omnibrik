// Помощник коробки для проверки мостов: настоящая работа (deploy/lib/box-work.ts), только ждёт меньше, сокеты свои, а программу моста открывает Node.
import { writeFileSync } from 'node:fs';
import { work } from '../../deploy/lib/box-work.ts';

// Проверка убивает помощника посреди работы и должна знать кого.
if (process.argv[2] === 'tend') writeFileSync(process.env.BOX_PID!, String(process.pid));
process.exit(await work(process.argv.slice(2), {
  modules: false, platform: 'test-x64', keys: [process.env.BOX_KEY!], dump: async () => {}, load: async () => {},
  bridges: { open: (program) => [process.execPath, program], run: { every: 150, patience: 60_000 }, waits: { start: 20, update: 20, calm: 0.5 }, sockets: JSON.parse(process.env.BOX_SOCKETS!) as object },
}));
