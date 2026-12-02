/**
 * Pure TypeScript Markdown table parser, serializer, and TSV clipboard helper.
 * Intentionally has zero DOM or JupyterLab dependencies so it can be unit-tested in Node.
 */

export type ColumnAlignment = 'left' | 'center' | 'right' | 'none';

export interface ParsedMarkdownTable {
  /** Verbatim text preceding the table (including any trailing newline before the header row). */
  before: string;
  /** Verbatim text following the table (including any leading newline after the last table row). */
  after: string;
  /** Header cell values (unescaped). */
  headers: string[];
  /** Column alignments parsed from the separator row. */
  alignments: ColumnAlignment[];
  /** Data rows (unescaped cell values). */
  rows: string[][];
}

/**
 * Unescape `\|` back to `|` for clean editing inside the table grid.
 */
export function unescapeCellContent(cell: string): string {
  let out = '';
  for (let i = 0; i < cell.length; i++) {
    const ch = cell[i];
    if (ch === '\\' && i + 1 < cell.length && cell[i + 1] === '|') {
      out += '|';
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Escape unescaped `|` characters as `\|` and normalize line breaks so
 * Marked.js never splits table cells on `$|F|$` or multiline text.
 */
export function escapeCellContent(cell: string): string {
  const normalized = cell.replace(/\r?\n/g, ' ').trim();
  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '\\') {
      if (i + 1 < normalized.length) {
        out += ch + normalized[i + 1];
        i++;
      } else {
        out += ch;
      }
    } else if (ch === '|') {
      out += '\\|';
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Split a Markdown table row on unescaped `|` characters, ignoring any `|`
 * inside inline math (`$...$`), display math (`$$...$$`), inline code (`` `...` ``),
 * or escaped pipes (`\|`).
 */
export function splitMarkdownRow(line: string): { cells: string[]; hasPipe: boolean } {
  const trimmed = line.trim();
  if (!trimmed) {
    return { cells: [], hasPipe: false };
  }

  const rawParts: string[] = [];
  let current = '';
  let hasPipe = false;
  let mathDelim: 0 | 1 | 2 = 0;
  let codeTicks = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

    // Inside inline code span: wait for matching run of backticks.
    if (codeTicks > 0) {
      if (ch === '`') {
        let run = 1;
        while (i + run < trimmed.length && trimmed[i + run] === '`') {
          run++;
        }
        current += trimmed.slice(i, i + run);
        i += run - 1;
        if (run === codeTicks) {
          codeTicks = 0;
        }
      } else {
        current += ch;
      }
      continue;
    }

    // Backslash escape: preserve `\|`, `\$`, `\\`, etc. without triggering delimiters or splitting.
    if (ch === '\\' && i + 1 < trimmed.length) {
      current += ch + trimmed[i + 1];
      i++;
      continue;
    }

    // Backtick opens inline code span when outside math.
    if (ch === '`' && mathDelim === 0) {
      let run = 1;
      while (i + run < trimmed.length && trimmed[i + run] === '`') {
        run++;
      }
      codeTicks = run;
      current += trimmed.slice(i, i + run);
      i += run - 1;
      continue;
    }

    // Dollar sign toggles inline ($...$) or display ($$...$$) math.
    if (ch === '$') {
      if (mathDelim === 0) {
        if (i + 1 < trimmed.length && trimmed[i + 1] === '$') {
          mathDelim = 2;
          current += '$$';
          i++;
        } else {
          mathDelim = 1;
          current += '$';
        }
      } else if (mathDelim === 2) {
        if (i + 1 < trimmed.length && trimmed[i + 1] === '$') {
          mathDelim = 0;
          current += '$$';
          i++;
        } else {
          current += '$';
        }
      } else {
        mathDelim = 0;
        current += '$';
      }
      continue;
    }

    // Unescaped pipe outside math & code splits columns.
    if (ch === '|' && mathDelim === 0) {
      hasPipe = true;
      rawParts.push(current);
      current = '';
      continue;
    }

    current += ch;
  }

  rawParts.push(current);

  if (!hasPipe) {
    return { cells: [], hasPipe: false };
  }

  // Strip leading empty segment if line starts with `|`
  if (rawParts.length > 1 && rawParts[0].trim() === '') {
    rawParts.shift();
  }
  // Strip trailing empty segment if line ends with an unescaped `|`
  if (rawParts.length > 1 && rawParts[rawParts.length - 1].trim() === '') {
    rawParts.pop();
  }

  const cells = rawParts.map(part => unescapeCellContent(part.trim()));
  return { cells, hasPipe: true };
}

function parseSeparatorCell(cell: string): ColumnAlignment | null {
  const trimmed = cell.trim();
  if (!/^:?-+:?$/.test(trimmed)) {
    return null;
  }
  const startsColon = trimmed.startsWith(':');
  const endsColon = trimmed.endsWith(':');
  if (startsColon && endsColon) {
    return 'center';
  }
  if (startsColon) {
    return 'left';
  }
  if (endsColon) {
    return 'right';
  }
  return 'none';
}

function parseSeparatorRow(line: string): ColumnAlignment[] | null {
  const { cells, hasPipe } = splitMarkdownRow(line);
  if (!hasPipe || cells.length === 0) {
    return null;
  }
  const alignments: ColumnAlignment[] = [];
  for (const cell of cells) {
    const align = parseSeparatorCell(cell);
    if (align === null) {
      return null;
    }
    alignments.push(align);
  }
  return alignments;
}

interface LineSpan {
  text: string;
  start: number;
  end: number; // index right before line break (or end of string)
}

function splitLinesWithOffsets(source: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') {
      const end = i > start && source[i - 1] === '\r' ? i - 1 : i;
      spans.push({ text: source.slice(start, end), start, end });
      start = i + 1;
    }
  }
  spans.push({ text: source.slice(start), start, end: source.length });
  return spans;
}

/**
 * Find and parse the first Markdown pipe table in a cell's source.
 * Returns `null` if no valid Markdown table is present.
 */
export function parseMarkdownTable(source: string): ParsedMarkdownTable | null {
  const lines = splitLinesWithOffsets(source);
  let fenceMarker: string | null = null;

  for (let i = 0; i < lines.length - 1; i++) {
    const trimmed = lines[i].text.trim();

    // Track fenced code blocks so we ignore pipe examples inside ```...```
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      if (!fenceMarker) {
        fenceMarker = markerChar;
      } else if (fenceMarker === markerChar) {
        fenceMarker = null;
      }
      continue;
    }
    if (fenceMarker) {
      continue;
    }

    const headerSplit = splitMarkdownRow(lines[i].text);
    if (!headerSplit.hasPipe || headerSplit.cells.length === 0) {
      continue;
    }

    const alignments = parseSeparatorRow(lines[i + 1].text);
    if (!alignments) {
      continue;
    }

    // Collect body rows starting at i + 2
    let lastRowIdx = i + 1;
    const rawRows: string[][] = [];
    for (let j = i + 2; j < lines.length; j++) {
      if (lines[j].text.trim() === '') {
        break;
      }
      const rowSplit = splitMarkdownRow(lines[j].text);
      if (!rowSplit.hasPipe) {
        break;
      }
      rawRows.push(rowSplit.cells);
      lastRowIdx = j;
    }

    const colCount = Math.max(
      headerSplit.cells.length,
      alignments.length,
      ...rawRows.map(r => r.length)
    );

    const headers = Array.from({ length: colCount }, (_, idx) => headerSplit.cells[idx] ?? '');
    const normalizedAlignments = Array.from<unknown, ColumnAlignment>(
      { length: colCount },
      (_, idx) => alignments[idx] ?? 'none'
    );
    const rows = rawRows.map(r =>
      Array.from({ length: colCount }, (_, idx) => r[idx] ?? '')
    );

    const before = source.slice(0, lines[i].start);
    const after = source.slice(lines[lastRowIdx].end);

    return {
      before,
      after,
      headers,
      alignments: normalizedAlignments,
      rows
    };
  }

  return null;
}

function formatSeparatorCell(alignment: ColumnAlignment, width: number): string {
  const w = Math.max(3, width);
  switch (alignment) {
    case 'left':
      return ':' + '-'.repeat(w - 1);
    case 'center':
      return ':' + '-'.repeat(Math.max(1, w - 2)) + ':';
    case 'right':
      return '-'.repeat(w - 1) + ':';
    case 'none':
    default:
      return '-'.repeat(w);
  }
}

/**
 * Serialize a parsed table back into cleanly aligned Markdown pipe-table syntax,
 * preserving `before` and `after` verbatim and escaping unescaped `|` as `\|`.
 */
export function serializeMarkdownTable(table: ParsedMarkdownTable): string {
  const colCount = Math.max(
    1,
    table.headers.length,
    table.alignments.length,
    ...table.rows.map(r => r.length)
  );

  const escapedHeaders = Array.from({ length: colCount }, (_, idx) =>
    escapeCellContent(table.headers[idx] ?? '')
  );
  const escapedRows = table.rows.map(r =>
    Array.from({ length: colCount }, (_, idx) => escapeCellContent(r[idx] ?? ''))
  );
  const alignments = Array.from<unknown, ColumnAlignment>(
    { length: colCount },
    (_, idx) => table.alignments[idx] ?? 'none'
  );

  const colWidths = Array.from({ length: colCount }, (_, c) => {
    let maxLen = Math.max(3, escapedHeaders[c].length);
    for (const row of escapedRows) {
      if (row[c].length > maxLen) {
        maxLen = row[c].length;
      }
    }
    return maxLen;
  });

  const formatRow = (cells: string[]): string =>
    '| ' + cells.map((cell, c) => cell.padEnd(colWidths[c], ' ')).join(' | ') + ' |';

  const headerLine = formatRow(escapedHeaders);
  const sepLine =
    '| ' +
    alignments.map((align, c) => formatSeparatorCell(align, colWidths[c])).join(' | ') +
    ' |';
  const bodyLines = escapedRows.map(formatRow);

  const tableText = [headerLine, sepLine, ...bodyLines].join('\n');
  return `${table.before}${tableText}${table.after}`;
}

/**
 * Parse clipboard TSV text (from Excel, Google Sheets, or Tracker) into a 2D array of strings.
 * Handles RFC-style quoted cells and strips a single trailing empty newline row.
 */
export function parseTsvClipboard(text: string): string[][] {
  if (!text) {
    return [];
  }

  // Strip a single trailing CRLF or LF that spreadsheets routinely append on copy.
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n$/, '');
  if (normalized === '') {
    return [];
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < normalized.length && normalized[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  rows.push(row);

  return rows;
}
