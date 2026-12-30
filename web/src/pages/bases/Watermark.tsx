// Водяной знак: имя и время поверх страниц баз. От фотографии экрана не спасает, но по снимку видно, кто его сделал.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { watermarked } from '@crm/shared/rights';
import { useMe } from '../../app/session';
import { locale } from '@crm/shared/i18n';

const safe = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function Watermark() {
  const me = useMe();
  const on = watermarked(me.access);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, [on]);
  const time = now.toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const image = useMemo(() => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><g transform="rotate(-24 160 100)" font-family="sans-serif" font-size="15" fill="#808080" text-anchor="middle"><text x="160" y="96">${safe(me.name)}</text><text x="160" y="116">${safe(time)}</text></g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }, [me.name, time]);
  // Поверх карточек и окон, поэтому живёт в самом конце страницы.
  return on ? createPortal(<div className="watermark" aria-hidden="true" style={{ backgroundImage: image }} />, document.body) : null;
}
