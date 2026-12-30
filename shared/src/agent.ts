// ИИ-агенты: ответы страницы подключений и страницы «Агент просит доступ».
import type { Change, Warning } from './config/doc.ts';
import type { KeyRights } from './operations.ts';

/** Программа, которая просит доступ. Имя она назвала сама, поэтому рядом показывают, куда уйдёт ответ. */
export interface AgentProgram {
  name: string;
  /** Адрес, на который вернётся человек. */
  returns: string;
  /** Ответ уйдёт программе на этом же компьютере. */
  local: boolean;
  /** Сайт, на котором лежит описание программы: его подделать нельзя. null: программа зарегистрировалась сама. */
  site: string | null;
}
/** GET /api/oauth/ask */
export type AgentConsent =
  | { ok: true; /** Вошедший вправе подключать агентов. */ may: boolean; program: AgentProgram; /** Эта программа уже подключена: её разрешения заменятся. */ known: { name: string; rights: KeyRights } | null }
  | { ok: false; text: string; back: string | null };

export type AskState = 'waiting' | 'done' | 'declined';
/** Просьба агента: необратимое делает только человек. */
export interface AgentAsk {
  id: string;
  keyId: string;
  agent: string;
  kind: 'config' | 'operation';
  title: string;
  /** Зачем это, словами агента. */
  note: string;
  state: AskState;
  createdAt: string;
  decidedAt: string | null;
}
/** GET /api/agents/asks/:id */
export interface AgentAskFull extends AgentAsk {
  /** Для операции: что именно будет сделано, строка на значение. */
  lines: { name: string; value: string }[];
  /** Где это посмотреть в CRM. */
  link: string | null;
  /** Для настройки: сам документ, страница сравнит его с системой. */
  doc: unknown;
}

/** GET /api/agents */
export interface AgentsReply {
  /** Адрес, который вставляют в программу. */
  url: string;
  /** Адрес открывается из интернета. Без этого приложения Claude и ChatGPT до CRM не дойдут. */
  reachable: boolean;
  /** Как вошли подключения, у которых нет своего ключа. */
  programs: Record<string, { name: string; site: string | null; /** Срок входа истёк, программа попросит войти снова. */ asleep: boolean }>;
  asks: AgentAsk[];
}
/** GET /api/agents/changes: что агенты изменили, свежее сверху. */
export interface AgentChange {
  id: number;
  at: string;
  keyId: string;
  agent: string;
  text: string;
  link: string | null;
  /** Запись истории настройки: её можно вернуть. */
  history: { id: number; undone: boolean; changes: Change[]; partial: boolean } | null;
}
export type { Change, Warning };
