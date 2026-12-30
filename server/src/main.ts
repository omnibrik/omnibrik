// Запуск сервера. CRM_PROCESSES=4 поднимает четыре процесса на одном адресе: они делят запросы и присматривают друг за другом.
import cluster from 'node:cluster';
import { config } from './config.ts';

if (config.processes > 1 && cluster.isPrimary) (await import('./supervisor.ts')).supervise(config.processes);
else await (await import('./serve.ts')).serve();
