// Текст с простым форматированием. Разметку разбирает marked, а рисуют элементы React: чужой HTML остаётся обычным текстом.
import { marked, type Token, type Tokens } from 'marked';
import { createContext, Fragment, use, useState, type ReactNode } from 'react';
import { SafeLink } from './SafeLink';

export { SafeLink };

/** Что раздел показывает по-своему: свои страницы, картинки, видео. Возвращает undefined, если адрес не его. */
export interface Ways {
  link?: (href: string, children: ReactNode, alone: boolean) => ReactNode | undefined;
  image?: (href: string, label: string) => ReactNode | undefined;
}
const Own = createContext<Ways>({});
function OwnLink({ href, alone, children }: { href: string; alone: boolean; children: ReactNode }) {
  return use(Own).link?.(href, children, alone) ?? <SafeLink href={href}>{children}</SafeLink>;
}
// Картинку с чужого адреса сами не загружаем: её показывает только раздел, который знает, откуда она.
function OwnImage({ href, label }: { href: string; label: string }) {
  return use(Own).image?.(href, label) ?? <SafeLink href={href}>{label || href}</SafeLink>;
}
/** Отметки только для себя: никуда не отправляются. */
function Check({ on, children }: { on: boolean; children: ReactNode }) {
  const [checked, setChecked] = useState(on);
  return <li className="md-check"><label><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> <span>{children}</span></label></li>;
}

/** marked отдаёт текст с &amp; и &lt;. React закодирует его сам, поэтому возвращаем обычные знаки. */
const plain = (text: string) => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, x: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[x]!);

function inline(tokens: Token[] | undefined, alone = false): ReactNode {
  return tokens?.map((t, i) => {
    switch (t.type) {
      case 'strong': return <strong key={i}>{inline(t.tokens)}</strong>;
      case 'em': return <em key={i}>{inline(t.tokens)}</em>;
      case 'del': return <del key={i}>{inline(t.tokens)}</del>;
      case 'codespan': return <code key={i}>{plain(t.text)}</code>;
      case 'br': return <br key={i} />;
      case 'link': return <OwnLink key={i} href={t.href} alone={alone}>{inline(t.tokens)}</OwnLink>;
      case 'image': return <OwnImage key={i} href={t.href} label={plain(t.text)} />;
      case 'text':
      case 'escape': return <Fragment key={i}>{'tokens' in t && t.tokens ? inline(t.tokens) : plain(t.text)}</Fragment>;
      default: return <Fragment key={i}>{t.raw}</Fragment>;
    }
  });
}
function blocks(tokens: Token[]): ReactNode {
  return tokens.map((t, i) => {
    switch (t.type) {
      case 'space': return null;
      case 'heading': return <h4 key={i} data-level={t.depth}>{inline(t.tokens)}</h4>;
      // Ссылка или картинка на отдельной строке может стать видео, карточкой или рисунком во всю ширину.
      case 'paragraph': return t.tokens?.length === 1 && ['link', 'image'].includes(t.tokens[0].type) ? <div key={i} className="md-alone">{inline(t.tokens, true)}</div> : <p key={i}>{inline(t.tokens)}</p>;
      case 'text': return <Fragment key={i}>{'tokens' in t && t.tokens ? inline(t.tokens) : plain(t.text)}</Fragment>;
      case 'blockquote': return <blockquote key={i}>{blocks(t.tokens ?? [])}</blockquote>;
      case 'code': return <pre key={i}><code>{t.text}</code></pre>;
      case 'hr': return <hr key={i} />;
      case 'list': {
        const items = (t as Tokens.List).items.map((x, k) => (x.task ? <Check key={k} on={!!x.checked}>{blocks(x.tokens.filter((y) => (y.type as string) !== 'checkbox'))}</Check> : <li key={k}>{blocks(x.tokens)}</li>));
        return t.ordered ? <ol key={i} start={Number(t.start) || 1}>{items}</ol> : <ul key={i}>{items}</ul>;
      }
      case 'table': {
        const { header, rows } = t as Tokens.Table;
        const cell = (x: Tokens.TableCell) => (x.align ? { textAlign: x.align } : undefined);
        return (
          <div key={i} className="md-table" tabIndex={0} role="region" aria-label={header.map((h) => plain(h.text)).join(', ')}>
            <table><thead><tr>{header.map((x, k) => <th key={k} style={cell(x)}>{inline(x.tokens)}</th>)}</tr></thead><tbody>{rows.map((r, n) => <tr key={n}>{r.map((x, k) => <td key={k} style={cell(x)}>{inline(x.tokens)}</td>)}</tr>)}</tbody></table>
          </div>
        );
      }
      default: return <p key={i}>{t.raw}</p>;
    }
  });
}
const NONE: Ways = {};
export const Markdown = ({ text, ways = NONE }: { text: string; ways?: Ways }) => <Own value={ways}><div className="md">{blocks(marked.lexer(text, { gfm: true, breaks: true }))}</div></Own>;
