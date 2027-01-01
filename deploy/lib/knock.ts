// Вопрос по местному сокету: мост и CRM разговаривают только через них, портов у моста нет.
import { request } from 'node:http';

/** Код ответа. 0: никто не ответил. */
export const knock = (socketPath: string, path: string, wait = 5000): Promise<number> => new Promise((done) => {
  const q = request({ socketPath, path, timeout: wait, agent: false, headers: { host: 'crm', connection: 'close' } }, (r) => {
    r.resume();
    done(r.statusCode ?? 0);
  });
  q.on('timeout', () => q.destroy()).on('error', () => done(0)).on('close', () => done(0)).end();
});
/** Мост запущен и готов принимать события. */
export const READY = '/_matrix/mau/ready';
/** CRM принимает запросы моста. Её «подождите» (503) тоже значит, что моста она сейчас не слышит. */
export const crmHears = async (socket: string, wait?: number): Promise<boolean> => {
  const status = await knock(socket, '/_matrix/client/versions', wait);
  return status > 0 && status < 500;
};
