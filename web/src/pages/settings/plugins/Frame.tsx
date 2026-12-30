// Своя страница модуля или страница разработчика в iframe. Она не видит ни кук, ни хранилища, ни содержимого CRM: только сообщения, а каждую её просьбу проверяет сервер.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import type { Json } from '@crm/shared/fields';
import { lang, tr } from '@crm/shared/i18n';
import type { FrameAsk, FrameHello, FrameInfo, Subject } from '@crm/shared/plugin';
import { api, ApiFail } from '../../../app/api';
import { useMe } from '../../../app/session';
import { Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';

const COLORS = ['--ink', '--ink-2', '--muted', '--surface', '--sunken', '--line', '--accent', '--danger', '--ok', '--warn'];
/** Тот же запрет, что на сервере: страница открывает только адреса внутри CRM. */
const INNER = /^\/(?![/\\])[^\\\s]*$/;

export function Frame({ module, panel, name, height, subject }: { module: string; panel: string; name: string; height: number; subject: Subject }) {
  const me = useMe();
  const [, go] = useLocation();
  const box = useRef<HTMLIFrameElement>(null);
  const [tall, setTall] = useState(height);
  const at = `/modules/${module}/panels/${panel}/frame`;
  const open = () => api.post<FrameInfo>(at, { subject });
  // Адрес страницы берётся один раз: перезагрузка стёрла бы то, что человек в ней набрал. Дальше обновляется только билет.
  const { data: info, error } = useQuery<FrameInfo, ApiFail>({ queryKey: ['@module-frame', at, subject.kind, subject.id], queryFn: open, staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false });

  useEffect(() => {
    if (!info) return;
    let ticket = info;
    let renewing: Promise<FrameInfo> | null = null;
    /** Билет живёт пять минут. Новый берётся с входом самого человека, поэтому у закрытого доступа он не продлится. */
    const fresh = async (must = false): Promise<string> => {
      if (must || Date.parse(ticket.until) - Date.now() < 30_000) ticket = await (renewing ??= open().finally(() => { renewing = null; }));
      return ticket.ticket;
    };
    const page = () => {
      const w = box.current?.contentWindow;
      // Своя страница лежит во вложенной рамке: внешняя держит запреты.
      return w && info.origin === null ? (w[0] as Window | undefined) : w;
    };
    const send = (m: object) => page()?.postMessage({ crm: 1, ...m }, info.origin ?? '*');
    const colors = () => {
      const css = getComputedStyle(document.documentElement);
      return Object.fromEntries(COLORS.map((c) => [c, css.getPropertyValue(c === '--muted' ? '--ink-2' : c).trim()]));
    };
    const hello = () => {
      const m: Omit<FrameHello, 'crm'> = { hello: { module, user: { id: me.id, name: me.name }, lang: lang(), theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', colors: colors(), subject } };
      send(m);
    };
    const ask = async (body: { call: string; input: Json } | { run: string; input: Json }): Promise<Json> => {
      const post = async (must: boolean) => (await api.post<{ value: Json }>('/modules/ask', { ticket: await fresh(must), ...body })).value;
      try {
        return await post(false);
      } catch (e) {
        if (!(e instanceof ApiFail) || e.code !== 'ticket') throw e;
        return post(true);
      }
    };
    const hear = async (e: MessageEvent<FrameAsk>) => {
      const m = e.data;
      if (!e.source || e.source !== page() || e.origin !== (info.origin ?? 'null') || m?.crm !== 1) return;
      if (m.ask === 'hello') return hello();
      if (m.ask === 'height') return setTall(Math.min(4000, Math.max(80, Number(m.px) || height)));
      if (m.ask === 'toast') return say(String(m.text).slice(0, 300));
      if (m.ask === 'open') return INNER.test(String(m.path)) ? go(String(m.path)) : undefined;
      if (typeof m.id !== 'number') return;
      try {
        send({ id: m.id, value: m.ask === 'ticket' ? await fresh(true) : m.ask === 'call' ? await ask({ call: String(m.op), input: m.input }) : await ask({ run: String(m.fn), input: m.input }) });
      } catch (x) {
        const f = x instanceof ApiFail ? x : null;
        send({ id: m.id, error: { code: f?.code ?? 'crash', message: f?.message ?? tr('Что-то пошло не так'), fields: f?.fields ?? {} } });
      }
    };
    window.addEventListener('message', hear);
    // В style лежит и цвет выделения, и высота клавиатуры: говорим модулю, только когда вид и правда другой.
    const seen = () => JSON.stringify([lang(), document.documentElement.dataset.theme, colors()]);
    let told = seen();
    const look = new MutationObserver(() => {
      const now = seen();
      if (now === told) return;
      told = now;
      hello();
    });
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-skin', 'style', 'lang'] });
    return () => {
      window.removeEventListener('message', hear);
      look.disconnect();
    };
  }, [info]);

  const [src, setSrc] = useState('');
  useEffect(() => { if (info) setSrc(info.origin === null ? `${info.src}&theme=${document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'}` : info.src); }, [info]);
  if (error) return <p className="hint">{error.message}</p>;
  if (!info || !src) return <Loading />;
  return <iframe ref={box} className="mp-frame" title={name} src={src} sandbox={info.sandbox} referrerPolicy="no-referrer" allow="" style={{ height: tall }} />;
}
