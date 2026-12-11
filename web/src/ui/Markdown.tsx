import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * A small, safe renderer for the subset of Markdown the assistant writes:
 * paragraphs, headings, lists, tables, code, bold, italic and links. It builds
 * React elements directly, so nothing in an answer is ever treated as HTML.
 */

const INLINE = /(`[^`\n]+`)|(\*\*[^\n]+?\*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(\*[^*\s](?:[^*\n]*[^*\s])?\*)|(\b_[^_\n]+_\b)/;

function link(label: string, href: string, key: string): ReactNode {
  const inner = inline(label, `${key}l`);
  if (/^\/(?!\/)/.test(href)) {
    return (
      <Link key={key} to={href}>
        {inner}
      </Link>
    );
  }
  if (/^https?:\/\//i.test(href)) {
    return (
      <a key={key} href={href} target="_blank" rel="noreferrer noopener">
        {inner}
      </a>
    );
  }
  return <span key={key}>{inner}</span>;
}

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) {
      out.push(rest);
      break;
    }
    if (match.index > 0) out.push(rest.slice(0, match.index));
    const token = match[0];
    const k = `${key}-${n++}`;
    if (match[1]) out.push(<code key={k}>{token.slice(1, -1)}</code>);
    else if (match[2]) out.push(<strong key={k}>{inline(token.slice(2, -2), k)}</strong>);
    else if (match[3]) {
      const parts = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      out.push(parts ? link(parts[1]!, parts[2]!, k) : token);
    } else out.push(<em key={k}>{inline(token.slice(1, -1), k)}</em>);
    rest = rest.slice(match.index + token.length);
  }
  return out;
}

/** A line that is nothing but a link the assistant made with link_to_page. */
const PAGE_LINK = /^\s*<?(https?:\/\/[^\s/]+(\/l\/[A-Za-z0-9_-]{22}))>?\s*$/;

/** A Ducat link shown as what it would unfurl into: its picture, opening the page behind it. */
function LinkCard({ path }: { path: string }) {
  return (
    <a className="md-link-card" href={path}>
      <img src={`${path}/image.png`} alt="Open in Ducat" loading="lazy" />
    </a>
  );
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

const isDivider = (line: string | undefined): boolean => !!line && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const looksNumeric = (text: string): boolean => /^[−\-+(]?[$€£]?\s?[\d,]+(\.\d+)?%?\)?$/.test(text.replace(/\*/g, '').trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const k = `b${key++}`;

    if (!line.trim()) {
      i++;
      continue;
    }

    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) body.push(lines[i++]!);
      i++;
      blocks.push(
        <pre key={k}>
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const pageLink = PAGE_LINK.exec(line);
    if (pageLink) {
      // the same origin's path: the picture and the redirect are served here
      blocks.push(<LinkCard key={k} path={pageLink[2]!} />);
      i++;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(
        <p key={k} className={`md-h md-h${Math.min(3, heading[1]!.length)}`}>
          {inline(heading[2]!, k)}
        </p>,
      );
      i++;
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push(<hr key={k} />);
      i++;
      continue;
    }

    if (line.includes('|') && isDivider(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      const numeric = head.map((_, col) => rows.length > 0 && rows.every((r) => !r[col] || looksNumeric(r[col]!)));
      blocks.push(
        <div key={k} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {head.map((h, col) => (
                  <th key={col} className={numeric[col] ? 'num' : undefined}>
                    {inline(h, `${k}h${col}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {head.map((_, col) => (
                    <td key={col} className={numeric[col] ? 'num' : undefined}>
                      {inline(row[col] ?? '', `${k}r${r}c${col}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const bullet = /^\s*[-*•]\s+(.*)$/;
    const numbered = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const pattern = ordered ? numbered : bullet;
      const items: string[] = [];
      while (i < lines.length) {
        const current = lines[i]!;
        const m = pattern.exec(current);
        if (m) items.push(m[1]!);
        else if (current.trim() && /^\s{2,}/.test(current) && items.length) items[items.length - 1] += ` ${current.trim()}`;
        else break;
        i++;
      }
      const children = items.map((item, n) => <li key={n}>{inline(item, `${k}i${n}`)}</li>);
      blocks.push(ordered ? <ol key={k}>{children}</ol> : <ul key={k}>{children}</ul>);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={k}>{inline(quote.join(' '), k)}</blockquote>);
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !PAGE_LINK.test(lines[i]!) &&
      !/^\s*```/.test(lines[i]!) &&
      !/^#{1,4}\s/.test(lines[i]!) &&
      !bullet.test(lines[i]!) &&
      !numbered.test(lines[i]!) &&
      !(lines[i]!.includes('|') && isDivider(lines[i + 1]))
    ) {
      para.push(lines[i++]!);
    }
    blocks.push(
      <p key={k}>
        {para.flatMap((text, n) => (n === 0 ? inline(text, `${k}p${n}`) : [<br key={`${k}br${n}`} />, ...inline(text, `${k}p${n}`)]))}
      </p>,
    );
  }

  return <div className="md">{blocks}</div>;
}
