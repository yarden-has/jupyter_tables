import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdownTable,
  serializeMarkdownTable,
  parseTsvClipboard,
  splitMarkdownRow
} from '../src/tableParser.ts';

const ORIGINAL_NOTEBOOK_TABLE =
  '| ניסוי| $m \\pm \\delta m $|$2R \\pm \\delta (2R)$|$V \\pm \\delta V$|$F_{const} \\pm \\delta F_{const}$|\n' +
  '|----------------|----------|----|---|---|\n' +
  '|  כדור מתכת     |          |    |   |   |\n' +
  '|  כדור זכוכית   |          |    |   |   |\n';

test('parses the exact table from ניסוי 3 - מהירות סופית בזורם.ipynb', () => {
  const parsed = parseMarkdownTable(ORIGINAL_NOTEBOOK_TABLE);
  assert.ok(parsed, 'Expected table to be parsed');
  assert.equal(parsed.before, '');
  assert.equal(parsed.after, '\n');
  assert.deepEqual(parsed.headers, [
    'ניסוי',
    '$m \\pm \\delta m $',
    '$2R \\pm \\delta (2R)$',
    '$V \\pm \\delta V$',
    '$F_{const} \\pm \\delta F_{const}$'
  ]);
  assert.deepEqual(parsed.alignments, ['none', 'none', 'none', 'none', 'none']);
  assert.deepEqual(parsed.rows, [
    ['כדור מתכת', '', '', '', ''],
    ['כדור זכוכית', '', '', '', '']
  ]);
});

test('round-trips the exact notebook table cleanly and idempotently', () => {
  const parsed = parseMarkdownTable(ORIGINAL_NOTEBOOK_TABLE);
  assert.ok(parsed);
  parsed.rows[0][1] = '$(1.45 \\pm 0.01) \\times 10^{-2}$';
  const serialized = serializeMarkdownTable(parsed);
  const reparsed = parseMarkdownTable(serialized);
  assert.ok(reparsed);
  assert.deepEqual(reparsed.headers, parsed.headers);
  assert.deepEqual(reparsed.rows, parsed.rows);
  assert.equal(reparsed.before, '');
  assert.equal(reparsed.after, '\n');
  // Re-serializing produces identical output
  assert.equal(serializeMarkdownTable(reparsed), serialized);
});

test('preserves surrounding text (before and after) verbatim', () => {
  const source =
    '<div dir="rtl">\nכותרת לפני\n</div>\n\n' +
    '| גודל | ערך |\n' +
    '| :--- | ---: |\n' +
    '| $g$ | $9.81$ |\n\n' +
    'טקסט אחרי הטבלה';

  const parsed = parseMarkdownTable(source);
  assert.ok(parsed);
  assert.equal(parsed.before, '<div dir="rtl">\nכותרת לפני\n</div>\n\n');
  assert.equal(parsed.after, '\n\nטקסט אחרי הטבלה');
  assert.deepEqual(parsed.alignments, ['left', 'right']);

  const serialized = serializeMarkdownTable(parsed);
  assert.ok(serialized.startsWith('<div dir="rtl">\nכותרת לפני\n</div>\n\n'));
  assert.ok(serialized.endsWith('\n\nטקסט אחרי הטבלה'));
  assert.ok(serialized.includes('| :--- | ---: |') || serialized.includes(':---'));
});

test('ignores pipes inside inline math, display math, inline code, and escaped pipes', () => {
  const row = '| הכוח | $|F|$ | $$|a| + |b|$$ | `x | y` | א \\| ב |';
  const { cells, hasPipe } = splitMarkdownRow(row);
  assert.equal(hasPipe, true);
  assert.deepEqual(cells, ['הכוח', '$|F|$', '$$|a| + |b|$$', '`x | y`', 'א | ב']);
});

test('escapes unescaped pipes on serialization and unescapes back on parse', () => {
  const table = {
    before: '',
    after: '',
    headers: ['ביטוי', 'הערה'],
    alignments: ['none', 'center'],
    rows: [
      ['$|F| = mg$', 'ערך מוחלט'],
      ['a | b', '']
    ]
  };
  const md = serializeMarkdownTable(table);
  assert.ok(md.includes('$\\|F\\| = mg$'), `Expected escaped pipe in: ${md}`);
  assert.ok(md.includes('a \\| b'), `Expected escaped pipe in: ${md}`);

  const reparsed = parseMarkdownTable(md);
  assert.ok(reparsed);
  assert.deepEqual(reparsed.rows, [
    ['$|F| = mg$', 'ערך מוחלט'],
    ['a | b', '']
  ]);
  assert.deepEqual(reparsed.alignments, ['none', 'center']);
});

test('returns null when cell contains no valid Markdown table', () => {
  assert.equal(parseMarkdownTable('סתם טקסט עם | קו בודד'), null);
  assert.equal(parseMarkdownTable('```\n| a | b |\n|---|---|\n| 1 | 2 |\n```'), null);
});

test('parseTsvClipboard parses Excel, Google Sheets, and Tracker TSV data', () => {
  const excelTsv = '0.12\t1.45\t0.02\r\n0.24\t2.89\t0.02\r\n';
  assert.deepEqual(parseTsvClipboard(excelTsv), [
    ['0.12', '1.45', '0.02'],
    ['0.24', '2.89', '0.02']
  ]);

  const quotedTsv = '"a\tb"\t"line1\nline2"\n1\t2\n';
  assert.deepEqual(parseTsvClipboard(quotedTsv), [
    ['a\tb', 'line1\nline2'],
    ['1', '2']
  ]);

  assert.deepEqual(parseTsvClipboard(''), []);
});
