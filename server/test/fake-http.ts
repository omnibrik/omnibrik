// Поддельные сервисы для проверок: Meta, Телеграм, чужой API.
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * CRM бросила запрос на полпути, например у неё вышло время: отвечать уже некому, и проверку это не роняет.
 * Любая другая ошибка поддельного сервиса видна сразу.
 */
export const answering = (serve: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>) => (req: IncomingMessage, res: ServerResponse): void =>
  void serve(req, res).catch((e) => { if (req.complete && e !== req.errored) throw e; });
