import React, { type ReactNode } from 'react';
import { OriginalLangBlock } from './OriginalLangBlock';

function safeHref(value: string): string | null {
  const href = value.trim();
  if (/^(https?:|mailto:|\/|#|\.\.?\/)/i.test(href)) return href;
  return null;
}

function renderInline(source: string, keyPrefix: string): ReactNode[] {
  const expression = /(`[^`]+`|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*]+)\*|_([^_]+)_|(https?:\/\/[^\s<]+))/g;
  const output: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = expression.exec(source)) !== null) {
    if (match.index > lastIndex) output.push(source.slice(lastIndex, match.index));
    const token = match[0];
    const id = `${keyPrefix}-${key++}`;
    if (token.startsWith('`')) {
      output.push(<code className="markdown-inline-code" key={id}>{token.slice(1, -1)}</code>);
    } else if (match[2] && match[3]) {
      const href = safeHref(match[3]);
      output.push(href
        ? <a href={href} key={id} target={/^https?:/i.test(href) ? '_blank' : undefined} rel={/^https?:/i.test(href) ? 'noreferrer' : undefined}>{renderInline(match[2], id)}</a>
        : match[2]);
    } else if (match[4] || match[5]) {
      output.push(<strong key={id}>{renderInline(match[4] || match[5], id)}</strong>);
    } else if (match[6]) {
      output.push(<del key={id}>{renderInline(match[6], id)}</del>);
    } else if (match[7] || match[8]) {
      output.push(<em key={id}>{renderInline(match[7] || match[8], id)}</em>);
    } else if (match[9]) {
      output.push(<a href={match[9]} target="_blank" rel="noreferrer" key={id}>{match[9]}</a>);
    }
    lastIndex = expression.lastIndex;
  }
  if (lastIndex < source.length) output.push(source.slice(lastIndex));
  return output;
}

function isTableDivider(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function renderOriginalToken(code: string, key: string): ReactNode | null {
  if (!code.startsWith('orig|~|')) return null;
  const [, word, translit, strongs, gloss, morph, verseRef] = code.split('|~|');
  if (!word?.trim() || !strongs?.trim()) return null;
  return <OriginalLangBlock key={key} word={word} translit={translit} strongs={strongs} gloss={gloss} morph={morph} verseRef={verseRef} />;
}

function renderBlocks(lines: string[], prefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let paragraph: string[] = [];
  let index = 0;
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    nodes.push(<p key={`${prefix}-p-${index++}`}>{renderInline(paragraph.join('\n'), `${prefix}-i-${index}`)}</p>);
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { flushParagraph(); index += 1; continue; }

    const fence = line.match(/^\s{0,3}(```+|~~~+)(.*)$/);
    if (fence) {
      flushParagraph();
      const marker = fence[1][0];
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s{0,3}${marker}{3,}\\s*$`).test(lines[index])) {
        codeLines.push(lines[index++]);
      }
      if (index < lines.length) index += 1;
      const code = codeLines.join('\n');
      const original = renderOriginalToken(code, `${prefix}-orig-${index}`);
      nodes.push(original ?? <pre key={`${prefix}-code-${index}`}><code>{code}</code></pre>);
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      const Tag = `h${heading[1].length}` as React.ElementType;
      nodes.push(<Tag key={`${prefix}-h-${index}`}>{renderInline(heading[2], `${prefix}-h-inline-${index}`)}</Tag>);
      index += 1;
      continue;
    }

    if (/^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) {
      flushParagraph();
      nodes.push(<hr key={`${prefix}-hr-${index}`} />);
      index += 1;
      continue;
    }

    if (index + 1 < lines.length && line.includes('|') && isTableDivider(lines[index + 1])) {
      flushParagraph();
      const headers = splitTableRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(splitTableRow(lines[index++]));
      }
      nodes.push(
        <div className="markdown-table-wrap" key={`${prefix}-table-${index}`}>
          <table><thead><tr>{headers.map((cell, cellIndex) => <th key={cellIndex}>{renderInline(cell, `${prefix}-th-${cellIndex}`)}</th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{headers.map((_, cellIndex) => <td key={cellIndex}>{renderInline(row[cellIndex] || '', `${prefix}-td-${rowIndex}-${cellIndex}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      flushParagraph();
      const quote: string[] = [];
      while (index < lines.length && /^\s{0,3}>/.test(lines[index])) quote.push(lines[index++].replace(/^\s{0,3}>\s?/, ''));
      nodes.push(<blockquote key={`${prefix}-quote-${index}`}>{renderBlocks(quote, `${prefix}-quote-${index}`)}</blockquote>);
      continue;
    }

    const listMatch = line.match(/^\s{0,3}([-+*]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      flushParagraph();
      const ordered = /^\d/.test(listMatch[1]);
      const items: Array<{ text: string; task?: boolean; checked?: boolean }> = [];
      while (index < lines.length) {
        const item = lines[index].match(/^\s{0,3}([-+*]|\d+[.)])\s+(.*)$/);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        const task = item[2].match(/^\[([ xX])\]\s+(.*)$/);
        items.push(task ? { text: task[2], task: true, checked: task[1].toLowerCase() === 'x' } : { text: item[2] });
        index += 1;
      }
      const List = ordered ? 'ol' : 'ul';
      nodes.push(<List key={`${prefix}-list-${index}`} className={items.some((item) => item.task) ? 'markdown-task-list' : undefined}>
        {items.map((item, itemIndex) => <li key={itemIndex}>
          {item.task && <input type="checkbox" checked={item.checked} readOnly aria-label={item.checked ? 'Completed task' : 'Incomplete task'} />}
          {renderInline(item.text, `${prefix}-li-${index}-${itemIndex}`)}
        </li>)}
      </List>);
      continue;
    }

    paragraph.push(line);
    index += 1;
  }
  flushParagraph();
  return nodes;
}

export function MessageContent({ content }: { content: string }) {
  return <div className="markdown-content">{renderBlocks(content.split(/\r?\n/), 'markdown')}</div>;
}
