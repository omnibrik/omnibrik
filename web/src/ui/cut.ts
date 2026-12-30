// Обрезанный многоточием текст виден целиком, если навести на него мышь. Одно правило на всю систему: про отдельный title помнить не нужно.
const ours = new WeakMap<Element, string>();

export function startCut(): void {
  addEventListener('mouseover', (e) => {
    let el = e.target instanceof Element ? e.target : null;
    for (let i = 0; el && i < 3; i++, el = el.parentElement) {
      const cut = el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis';
      const now = el.getAttribute('title');
      // Чужую подсказку не трогаем, а свою держим свежей: текст мог смениться.
      if (now !== null && now !== ours.get(el)) return;
      const text = cut ? (el.textContent ?? '').trim() : '';
      if (text) {
        el.setAttribute('title', text);
        ours.set(el, text);
        return;
      }
      if (now !== null) el.removeAttribute('title');
    }
  }, { passive: true });
}
