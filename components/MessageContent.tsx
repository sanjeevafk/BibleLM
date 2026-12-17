import React, { type ReactNode } from 'react';
import { OriginalLangBlock } from './OriginalLangBlock';

const SAFE_HREF_RE = /^(https?:|mailto:|\/|#|\.\.?\/)/i;
const HTTP_HREF_RE = /^https?:/i;
const INLINE_TOKEN_RE = /(`[^`]+`|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*]+)\*|_([^_]+)_|(https?:\/\/[^\s<]+))/g;
const TABLE_DIVIDER_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const PIPE_EDGE_RE = /^\|+|\|+$/g;
const FENCE_OPEN_RE = /^\s{0,3}(```+|~~~+)(.*)$/;
const FENCE_CLOSE_BACKTICK_RE = /^\s{0,3}`{3,}\s*$/;
const FENCE_CLOSE_TILDE_RE = /^\s{0,3}~{3,}\s*$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const BLOCKQUOTE_RE = /^\s{0,3}>/;
const BLOCKQUOTE_PREFIX_RE = /^\s{0,3}>\s?/;
const LIST_ITEM_RE = /^\s{0,3}([-+*]|\d+[.)])\s+(.*)$/;
const TASK_ITEM_RE = /^\[([ xX])\]\s+(.*)$/;
const LINE_SPLIT_RE = /\r?\n/;

function safeHref(value: string): string | null {
  const href = value.trim();
  if (SAFE_HREF_RE.test(href)) return href;
  return null;
}

function renderInline(source: string, keyPrefix: string): ReactNode[] {
  const expression = new RegExp(INLINE_TOKEN_RE.source, 'g');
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
        ? <a href={href} key={id} target={HTTP_HREF_RE.test(href) ? '_blank' : undefined} rel={HTTP_HREF_RE.test(href) ? 'noreferrer' : undefined}>{renderInline(match[2], id)}</a>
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
  return TABLE_DIVIDER_RE.test(line);
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(PIPE_EDGE_RE, '').split('|').map((cell) => cell.trim());
}

function renderOriginalToken(code: string, key: string): ReactNode | null {
  if (!code.startsWith('orig|~|')) return null;
  const [, word, transliteration, strongs, gloss, morph] = code.split('|~|');
  if (!word?.trim() || !strongs?.trim()) return null;
  return <OriginalLangBlock key={key} word={word} transliteration={transliteration} strongs={strongs} gloss={gloss} morph={morph} />;
}

function renderBlocks(lines: string[], prefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let paragraph: string[] = [];
  let index = 0;
  let paragraphKey = 0;
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const keyId = paragraphKey++;
    nodes.push(<p key={`${prefix}-p-${keyId}`}>{renderInline(paragraph.join('\n'), `${prefix}-i-${keyId}`)}</p>);
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { flushParagraph(); index += 1; continue; }

    const fence = line.match(FENCE_OPEN_RE);
    if (fence) {
      flushParagraph();
      const closeRe = fence[1][0] === '`' ? FENCE_CLOSE_BACKTICK_RE : FENCE_CLOSE_TILDE_RE;
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !closeRe.test(lines[index])) {
        codeLines.push(lines[index++]);
      }
      if (index < lines.length) index += 1;
      const code = codeLines.join('\n');
      const original = renderOriginalToken(code, `${prefix}-orig-${index}`);
      nodes.push(original ?? <pre key={`${prefix}-code-${index}`}><code>{code}</code></pre>);
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      flushParagraph();
      const Tag = `h${heading[1].length}` as React.ElementType;
      nodes.push(<Tag key={`${prefix}-h-${index}`}>{renderInline(heading[2], `${prefix}-h-inline-${index}`)}</Tag>);
      index += 1;
      continue;
    }

    if (HR_RE.test(line)) {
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

    if (BLOCKQUOTE_RE.test(line)) {
      flushParagraph();
      const quote: string[] = [];
      while (index < lines.length && BLOCKQUOTE_RE.test(lines[index])) quote.push(lines[index++].replace(BLOCKQUOTE_PREFIX_RE, ''));
      nodes.push(<blockquote key={`${prefix}-quote-${index}`}>{renderBlocks(quote, `${prefix}-quote-${index}`)}</blockquote>);
      continue;
    }

    const listMatch = line.match(LIST_ITEM_RE);
    if (listMatch) {
      flushParagraph();
      const ordered = /^\d/.test(listMatch[1]);
      const items: Array<{ text: string; task?: boolean; checked?: boolean }> = [];
      while (index < lines.length) {
        const item = lines[index].match(LIST_ITEM_RE);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        const task = item[2].match(TASK_ITEM_RE);
        items.push(task ? { text: task[2], task: true, checked: task[1].toLowerCase() === 'x' } : { text: item[2] });
        index += 1;
      }
      const List = ordered ? 'ol' : 'ul';
      nodes.push(<List key={`${prefix}-list-${index}`}>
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

export const MessageContent = React.memo(function MessageContent({ content }: { content: string }) {
  return <div className="markdown-content">{renderBlocks(content.split(LINE_SPLIT_RE), 'markdown')}</div>;
});
