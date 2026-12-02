import { Dialog } from '@jupyterlab/apputils';
import { IRenderMime, IRenderMimeRegistry, MimeModel } from '@jupyterlab/rendermime';
import { Widget } from '@lumino/widgets';
import {
  ColumnAlignment,
  ParsedMarkdownTable,
  parseTsvClipboard,
  serializeMarkdownTable
} from './tableParser';

export interface ILatexSnippet {
  label: string;
  title: string;
  snippet: string;
  /** Cursor offset from the start of `snippet` after insertion. */
  cursorOffset?: number;
  /** Cursor offset from the start of `snippet` when inserted into an empty cell. */
  emptyCursorOffset?: number;
  isMathToggle?: boolean;
}

const LATEX_SNIPPETS: ILatexSnippet[] = [
  { label: '±', title: 'Plus-minus (\\pm)', snippet: '\\pm ', cursorOffset: 4 },
  {
    label: 'Val ± Err',
    title: 'Value ± Error ($\\pm{}$)',
    snippet: '\\pm{}',
    cursorOffset: 4,
    emptyCursorOffset: 0
  },
  {
    label: '×10ⁿ',
    title: 'Scientific notation (\\times 10^{})',
    snippet: '\\times 10^{}',
    cursorOffset: 11
  },
  { label: 'a/b', title: 'Fraction (\\frac{}{})', snippet: '\\frac{}{}', cursorOffset: 6 },
  { label: '√', title: 'Square root (\\sqrt{})', snippet: '\\sqrt{}', cursorOffset: 6 },
  { label: 'xⁿ', title: 'Superscript (^{})', snippet: '^{}', cursorOffset: 2 },
  { label: 'xₙ', title: 'Subscript (_{})', snippet: '_{}', cursorOffset: 2 },
  { label: 'δ', title: 'Lowercase delta (\\delta)', snippet: '\\delta ', cursorOffset: 7 },
  { label: 'Δ', title: 'Uppercase delta (\\Delta)', snippet: '\\Delta ', cursorOffset: 7 },
  { label: 'μ', title: 'Mu (\\mu)', snippet: '\\mu ', cursorOffset: 4 },
  { label: 'σ', title: 'Sigma (\\sigma)', snippet: '\\sigma ', cursorOffset: 7 },
  { label: 'ρ', title: 'Rho (\\rho)', snippet: '\\rho ', cursorOffset: 5 },
  { label: 'π', title: 'Pi (\\pi)', snippet: '\\pi ', cursorOffset: 4 },
  { label: '°', title: 'Degree (^\\circ)', snippet: '^\\circ', cursorOffset: 6 },
  {
    label: '⟨x⟩',
    title: 'Angle brackets (\\langle \\rangle)',
    snippet: '\\langle  \\rangle',
    cursorOffset: 8
  },
  { label: '$...$', title: 'Toggle inline math ($...$)', snippet: '', isMathToggle: true }
];

const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

/**
 * Return a generic starter Markdown table template.
 */
export function createStarterTable(): ParsedMarkdownTable {
  return {
    before: '',
    after: '\n',
    headers: ['Column 1', 'Column 2', 'Column 3'],
    alignments: ['none', 'none', 'none'],
    rows: [
      ['', '', ''],
      ['', '', '']
    ]
  };
}

/**
 * Detect initial table direction from `before` HTML or RTL characters in table cells.
 */
export function detectInitialRtl(table: ParsedMarkdownTable): boolean {
  if (/dir\s*=\s*["']rtl["']/i.test(table.before)) {
    return true;
  }
  if (/dir\s*=\s*["']ltr["']/i.test(table.before)) {
    return false;
  }
  return (
    table.headers.some(cell => RTL_CHAR_RE.test(cell)) ||
    table.rows.some(row => row.some(cell => RTL_CHAR_RE.test(cell)))
  );
}

function cloneTable(table: ParsedMarkdownTable): ParsedMarkdownTable {
  return {
    before: table.before,
    after: table.after,
    headers: [...table.headers],
    alignments: [...table.alignments],
    rows: table.rows.map(r => [...r])
  };
}

/**
 * Determine smart text direction for a table cell input.
 * Sets `ltr` when containing `$` or math/numbers without RTL characters,
 * and `rtl` when typing Hebrew or Arabic text.
 */
export function computeInputDir(value: string, defaultRtl: boolean): 'rtl' | 'ltr' {
  if (value.includes('$')) {
    return 'ltr';
  }
  if (RTL_CHAR_RE.test(value)) {
    return 'rtl';
  }
  if (/[0-9a-zA-Z\\+\-*/=<>^_{}()]/.test(value)) {
    return 'ltr';
  }
  return defaultRtl ? 'rtl' : 'ltr';
}

/**
 * Check if cursor position `pos` inside `text` is already inside `$...$` or `$$...$$`.
 */
function isCursorInsideMath(text: string, pos: number): boolean {
  let mathDelim: 0 | 1 | 2 = 0;
  const limit = Math.min(pos, text.length);
  for (let i = 0; i < limit; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < limit) {
      i++;
      continue;
    }
    if (ch === '$') {
      if (mathDelim === 0) {
        if (i + 1 < limit && text[i + 1] === '$') {
          mathDelim = 2;
          i++;
        } else {
          mathDelim = 1;
        }
      } else if (mathDelim === 2) {
        if (i + 1 < limit && text[i + 1] === '$') {
          mathDelim = 0;
          i++;
        }
      } else {
        mathDelim = 0;
      }
    }
  }
  return mathDelim !== 0;
}

interface ICellCoord {
  /** `-1` for header row, `>= 0` for data rows. */
  row: number;
  col: number;
}

/**
 * Visual Markdown table editor widget for JupyterLab's `Dialog`.
 */
export class TableEditorModalWidget
  extends Widget
  implements Dialog.IBodyWidget<ParsedMarkdownTable>
{
  private _table: ParsedMarkdownTable;
  private _isRtl: boolean;
  private _rendermime: IRenderMimeRegistry | null;
  private _previewRenderer: IRenderMime.IRenderer | null = null;
  private _previewTimer: number | null = null;

  private _toolbarEl!: HTMLElement;
  private _dirBtn!: HTMLButtonElement;
  private _gridHost!: HTMLElement;
  private _previewHost!: HTMLElement;
  private _lastFocus: { input: HTMLInputElement; coord: ICellCoord } | null = null;
  private _inputMap = new Map<string, HTMLInputElement>();

  constructor(
    initialTable: ParsedMarkdownTable,
    rendermime: IRenderMimeRegistry | null = null
  ) {
    super();
    this.addClass('jp-jupyter-table-modal');
    this._table = cloneTable(initialTable);
    this._isRtl = detectInitialRtl(initialTable);
    this._rendermime = rendermime;

    this._buildLayout();
    this._renderGrid();
    this._schedulePreview();
  }

  getValue(): ParsedMarkdownTable {
    const out = cloneTable(this._table);
    const rtlOpenRe = /(?:^|\n)<div\s+dir\s*=\s*["']rtl["']\s*>\s*$/i;
    const rtlCloseRe = /^\s*<\/div>(?:\s*$|\n)/i;
    const hasRtlWrapper = rtlOpenRe.test(out.before) && rtlCloseRe.test(out.after);

    if (this._isRtl && !hasRtlWrapper) {
      const prefix = out.before.trim().length > 0 ? `${out.before.replace(/\s*$/, '')}\n\n` : '';
      const suffix = out.after.trim().length > 0 ? `\n\n${out.after.replace(/^\s*/, '')}` : '\n';
      out.before = `${prefix}<div dir="rtl">\n\n`;
      out.after = `\n\n</div>${suffix === '\n' ? '\n' : suffix}`;
    } else if (!this._isRtl && hasRtlWrapper) {
      out.before = out.before.replace(rtlOpenRe, '').replace(/\n{2,}$/, '\n\n');
      out.after = out.after.replace(/^\s*<\/div>\s*/i, '\n');
    }
    return out;
  }

  dispose(): void {
    if (this._previewTimer !== null) {
      window.clearTimeout(this._previewTimer);
      this._previewTimer = null;
    }
    if (this._previewRenderer) {
      this._previewRenderer.dispose();
      this._previewRenderer = null;
    }
    super.dispose();
  }

  protected onAfterAttach(): void {
    this._schedulePreview();
    // Focus first editable cell when dialog opens.
    window.requestAnimationFrame(() => {
      const firstInput =
        this._inputMap.get(this._coordKey(0, 0)) ??
        this._inputMap.get(this._coordKey(-1, 0));
      if (firstInput) {
        firstInput.focus();
      }
    });
  }

  private _coordKey(row: number, col: number): string {
    return `${row}:${col}`;
  }

  private _buildLayout(): void {
    // 1. Top Toolbar
    this._toolbarEl = document.createElement('div');
    this._toolbarEl.className = 'jp-jupyter-table-toolbar';

    const addRowBtn = this._makeToolbarButton(
      '+ Row',
      'Add row at bottom',
      () => this._addRow()
    );
    const addColBtn = this._makeToolbarButton(
      '+ Column',
      'Add column',
      () => this._addCol()
    );

    this._dirBtn = this._makeToolbarButton(
      this._dirButtonLabel(),
      'Toggle table direction (LTR / RTL)',
      () => {
        this._isRtl = !this._isRtl;
        this._dirBtn.textContent = this._dirButtonLabel();
        this._renderGrid();
        this._schedulePreview();
      }
    );

    this._toolbarEl.append(addRowBtn, addColBtn, this._dirBtn);
    this.node.appendChild(this._toolbarEl);

    // 2. LaTeX Quick-Insert Bar
    const latexBar = document.createElement('div');
    latexBar.className = 'jp-jupyter-table-latex-bar';

    const barLabel = document.createElement('span');
    barLabel.className = 'jp-jupyter-table-latex-label';
    barLabel.textContent = 'LaTeX:';
    latexBar.appendChild(barLabel);

    for (const item of LATEX_SNIPPETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jp-jupyter-table-latex-btn';
      btn.textContent = item.label;
      btn.title = item.title;
      // Prevent stealing focus from the active cell input
      btn.addEventListener('mousedown', e => {
        e.preventDefault();
      });
      btn.addEventListener('click', () => {
        this._insertSnippet(item);
      });
      latexBar.appendChild(btn);
    }

    this.node.appendChild(latexBar);

    // 3. Interactive Grid Host
    this._gridHost = document.createElement('div');
    this._gridHost.className = 'jp-jupyter-table-grid-host';
    this.node.appendChild(this._gridHost);

    // 4. Live Preview Panel
    const previewSection = document.createElement('div');
    previewSection.className = 'jp-jupyter-table-preview-section';

    const previewHeader = document.createElement('div');
    previewHeader.className = 'jp-jupyter-table-preview-header';
    previewHeader.textContent = 'Live Preview';
    previewSection.appendChild(previewHeader);

    this._previewHost = document.createElement('div');
    this._previewHost.className = 'jp-jupyter-table-preview-body';
    previewSection.appendChild(this._previewHost);

    this.node.appendChild(previewSection);
  }

  private _dirButtonLabel(): string {
    return this._isRtl ? 'Direction: RTL' : 'Direction: LTR';
  }

  private _makeToolbarButton(
    label: string,
    title: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'jp-jupyter-table-btn';
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private _addRow(): void {
    const colCount = this._table.headers.length;
    this._table.rows.push(Array.from({ length: colCount }, () => ''));
    const newRowIdx = this._table.rows.length - 1;
    this._renderGrid({ row: newRowIdx, col: 0 });
    this._schedulePreview();
  }

  private _addCol(): void {
    this._table.headers.push(`Column ${this._table.headers.length + 1}`);
    this._table.alignments.push('none');
    for (const row of this._table.rows) {
      row.push('');
    }
    const newColIdx = this._table.headers.length - 1;
    this._renderGrid({ row: -1, col: newColIdx });
    this._schedulePreview();
  }

  private _deleteRow(rowIdx: number): void {
    if (this._table.rows.length <= 1) {
      // Keep at least one empty row so the table stays valid and editable
      this._table.rows[0] = this._table.headers.map(() => '');
    } else {
      this._table.rows.splice(rowIdx, 1);
    }
    this._renderGrid();
    this._schedulePreview();
  }

  private _deleteCol(colIdx: number): void {
    if (this._table.headers.length <= 1) {
      return;
    }
    this._table.headers.splice(colIdx, 1);
    this._table.alignments.splice(colIdx, 1);
    for (const row of this._table.rows) {
      row.splice(colIdx, 1);
    }
    this._renderGrid();
    this._schedulePreview();
  }

  private _moveRow(rowIdx: number, delta: -1 | 1): void {
    const targetIdx = rowIdx + delta;
    if (targetIdx < 0 || targetIdx >= this._table.rows.length) {
      return;
    }
    const tmp = this._table.rows[rowIdx];
    this._table.rows[rowIdx] = this._table.rows[targetIdx];
    this._table.rows[targetIdx] = tmp;
    this._renderGrid({ row: targetIdx, col: 0 });
    this._schedulePreview();
  }

  private _moveCol(colIdx: number, delta: -1 | 1): void {
    const targetIdx = colIdx + delta;
    if (targetIdx < 0 || targetIdx >= this._table.headers.length) {
      return;
    }
    const swap = <T>(arr: T[]) => {
      const tmp = arr[colIdx];
      arr[colIdx] = arr[targetIdx];
      arr[targetIdx] = tmp;
    };
    swap(this._table.headers);
    swap(this._table.alignments);
    for (const row of this._table.rows) {
      swap(row);
    }
    this._renderGrid({ row: -1, col: targetIdx });
    this._schedulePreview();
  }

  private _insertSnippet(item: ILatexSnippet): void {
    let target = this._lastFocus;
    if (!target || !document.body.contains(target.input)) {
      const fallbackInput =
        this._inputMap.get(this._coordKey(0, 0)) ??
        this._inputMap.get(this._coordKey(-1, 0));
      if (!fallbackInput) {
        return;
      }
      target = {
        input: fallbackInput,
        coord: this._inputMap.get(this._coordKey(0, 0))
          ? { row: 0, col: 0 }
          : { row: -1, col: 0 }
      };
    }

    const { input, coord } = target;
    const val = input.value;
    const start = input.selectionStart ?? val.length;
    const end = input.selectionEnd ?? val.length;

    let newValue = val;
    let newCursor = start;

    if (item.isMathToggle) {
      const trimmed = val.trim();
      if (start !== end) {
        const selected = val.slice(start, end);
        if (selected.startsWith('$') && selected.endsWith('$') && selected.length >= 2) {
          const unwrapped = selected.slice(1, -1);
          newValue = val.slice(0, start) + unwrapped + val.slice(end);
          newCursor = start + unwrapped.length;
        } else {
          const wrapped = `$${selected}$`;
          newValue = val.slice(0, start) + wrapped + val.slice(end);
          newCursor = start + wrapped.length;
        }
      } else if (trimmed.startsWith('$') && trimmed.endsWith('$') && trimmed.length >= 2) {
        newValue = trimmed.slice(1, -1);
        newCursor = newValue.length;
      } else if (val.length === 0) {
        newValue = '$$';
        newCursor = 1;
      } else {
        newValue = `$${val}$`;
        newCursor = newValue.length;
      }
    } else {
      const insideMath = isCursorInsideMath(val, start);
      const inserted = insideMath ? item.snippet : `$${item.snippet}$`;
      const baseOffset =
        item.emptyCursorOffset !== undefined && start === 0 && val.length === 0
          ? item.emptyCursorOffset
          : (item.cursorOffset ?? item.snippet.length);
      const offsetInInserted = insideMath ? baseOffset : baseOffset + 1;
      newValue = val.slice(0, start) + inserted + val.slice(end);
      newCursor = start + offsetInInserted;
    }

    input.value = newValue;
    this._updateCellValue(coord.row, coord.col, newValue, input);
    input.focus();
    input.setSelectionRange(newCursor, newCursor);
    this._schedulePreview();
  }

  private _updateCellValue(
    row: number,
    col: number,
    value: string,
    input: HTMLInputElement
  ): void {
    if (row === -1) {
      this._table.headers[col] = value;
    } else {
      this._table.rows[row][col] = value;
    }
    input.dir = computeInputDir(value, this._isRtl);
  }

  private _renderGrid(focusCoord?: ICellCoord): void {
    this._inputMap.clear();
    this._gridHost.innerHTML = '';

    const tableEl = document.createElement('table');
    tableEl.className = 'jp-jupyter-table-grid';
    tableEl.dir = this._isRtl ? 'rtl' : 'ltr';

    const colCount = this._table.headers.length;

    // Header Controls Row (col reorder + delete)
    const thead = document.createElement('thead');
    const colCtrlRow = document.createElement('tr');
    colCtrlRow.className = 'jp-jupyter-table-col-controls';

    const cornerTh = document.createElement('th');
    cornerTh.className = 'jp-jupyter-table-corner';
    colCtrlRow.appendChild(cornerTh);

    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      th.className = 'jp-jupyter-table-col-ctrl-cell';

      const prevBtn = this._makeIconButton(
        this._isRtl ? '▶' : '◀',
        'Move column earlier',
        () => this._moveCol(c, -1),
        c === 0
      );
      const nextBtn = this._makeIconButton(
        this._isRtl ? '◀' : '▶',
        'Move column later',
        () => this._moveCol(c, 1),
        c === colCount - 1
      );
      const delBtn = this._makeIconButton(
        '×',
        'Delete column',
        () => this._deleteCol(c),
        colCount <= 1,
        true
      );

      th.append(prevBtn, nextBtn, delBtn);
      colCtrlRow.appendChild(th);
    }
    thead.appendChild(colCtrlRow);

    // Header Inputs Row
    const headerRow = document.createElement('tr');
    headerRow.className = 'jp-jupyter-table-header-row';

    const headerLabelTh = document.createElement('th');
    headerLabelTh.className = 'jp-jupyter-table-row-ctrl';
    headerLabelTh.textContent = 'Header';
    headerLabelTh.title = 'Header row';
    headerRow.appendChild(headerLabelTh);

    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      const input = this._createCellInput(-1, c, this._table.headers[c] ?? '', true);
      th.appendChild(input);
      headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    tableEl.appendChild(thead);

    // Data Rows
    const tbody = document.createElement('tbody');
    this._table.rows.forEach((rowData, rIdx) => {
      const tr = document.createElement('tr');

      const rowCtrlTd = document.createElement('td');
      rowCtrlTd.className = 'jp-jupyter-table-row-ctrl';

      const upBtn = this._makeIconButton(
        '▲',
        'Move row up',
        () => this._moveRow(rIdx, -1),
        rIdx === 0
      );
      const downBtn = this._makeIconButton(
        '▼',
        'Move row down',
        () => this._moveRow(rIdx, 1),
        rIdx === this._table.rows.length - 1
      );
      const delBtn = this._makeIconButton(
        '×',
        'Delete row',
        () => this._deleteRow(rIdx),
        false,
        true
      );

      rowCtrlTd.append(upBtn, downBtn, delBtn);
      tr.appendChild(rowCtrlTd);

      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        const input = this._createCellInput(rIdx, c, rowData[c] ?? '', false);
        td.appendChild(input);
        tr.appendChild(td);
      }

      tbody.appendChild(tr);
    });
    tableEl.appendChild(tbody);

    this._gridHost.appendChild(tableEl);

    if (focusCoord) {
      const target = this._inputMap.get(this._coordKey(focusCoord.row, focusCoord.col));
      if (target) {
        target.focus();
      }
    }
  }

  private _makeIconButton(
    text: string,
    title: string,
    onClick: () => void,
    disabled: boolean,
    isDanger = false
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isDanger
      ? 'jp-jupyter-table-mini-btn jp-jupyter-table-mini-btn-danger'
      : 'jp-jupyter-table-mini-btn';
    btn.textContent = text;
    btn.title = title;
    btn.disabled = disabled;
    btn.tabIndex = -1;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private _createCellInput(
    row: number,
    col: number,
    value: string,
    isHeader: boolean
  ): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = isHeader
      ? 'jp-jupyter-table-cell-input jp-jupyter-table-header-input'
      : 'jp-jupyter-table-cell-input';
    input.value = value;
    input.dir = computeInputDir(value, this._isRtl);
    input.placeholder = isHeader ? 'Header...' : '';

    this._inputMap.set(this._coordKey(row, col), input);

    input.addEventListener('focus', () => {
      this._lastFocus = { input, coord: { row, col } };
    });

    input.addEventListener('input', () => {
      this._updateCellValue(row, col, input.value, input);
      this._schedulePreview();
    });

    input.addEventListener('keydown', e => this._handleCellKeyDown(e, row, col));
    input.addEventListener('paste', e => this._handleCellPaste(e, row, col));

    return input;
  }

  private _handleCellKeyDown(e: KeyboardEvent, row: number, col: number): void {
    const colCount = this._table.headers.length;
    const rowCount = this._table.rows.length;

    if (e.key === 'Enter') {
      // Prevent JupyterLab's Dialog from prematurely submitting on Enter
      e.preventDefault();
      e.stopPropagation();
      if (row >= rowCount - 1) {
        this._table.rows.push(Array.from({ length: colCount }, () => ''));
        this._renderGrid({ row: rowCount, col });
        this._schedulePreview();
      } else {
        this._focusCell(row + 1, col);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (row < rowCount - 1) {
        this._focusCell(row + 1, col);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (row > -1) {
        this._focusCell(row - 1, col);
      }
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const flatIndex = (row + 1) * colCount + col;
      const totalCells = (rowCount + 1) * colCount;
      const nextIndex = e.shiftKey
        ? (flatIndex - 1 + totalCells) % totalCells
        : (flatIndex + 1) % totalCells;
      const nextRow = Math.floor(nextIndex / colCount) - 1;
      const nextCol = nextIndex % colCount;
      this._focusCell(nextRow, nextCol);
    }
  }

  private _focusCell(row: number, col: number): void {
    const target = this._inputMap.get(this._coordKey(row, col));
    if (target) {
      target.focus();
      target.select();
    }
  }

  private _handleCellPaste(e: ClipboardEvent, startRow: number, startCol: number): void {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!text.includes('\t') && !text.includes('\n')) {
      return;
    }

    e.preventDefault();
    const matrix = parseTsvClipboard(text);
    if (matrix.length === 0) {
      return;
    }

    const maxPasteCols = Math.max(...matrix.map(r => r.length));
    const neededCols = startCol + maxPasteCols;
    while (this._table.headers.length < neededCols) {
      this._table.headers.push(`Column ${this._table.headers.length + 1}`);
      this._table.alignments.push('none');
      for (const row of this._table.rows) {
        row.push('');
      }
    }

    const colCount = this._table.headers.length;
    const neededDataRows = startRow + matrix.length;
    while (this._table.rows.length < neededDataRows) {
      this._table.rows.push(Array.from({ length: colCount }, () => ''));
    }

    for (let rOffset = 0; rOffset < matrix.length; rOffset++) {
      const targetRow = startRow + rOffset;
      const pastedRow = matrix[rOffset];
      for (let cOffset = 0; cOffset < pastedRow.length; cOffset++) {
        const targetCol = startCol + cOffset;
        const val = pastedRow[cOffset] ?? '';
        if (targetRow === -1) {
          this._table.headers[targetCol] = val;
        } else {
          this._table.rows[targetRow][targetCol] = val;
        }
      }
    }

    this._renderGrid({ row: startRow, col: startCol });
    this._schedulePreview();
  }

  private _schedulePreview(): void {
    if (this._previewTimer !== null) {
      window.clearTimeout(this._previewTimer);
    }
    this._previewTimer = window.setTimeout(() => {
      this._previewTimer = null;
      void this._renderPreview();
    }, 150);
  }

  private async _renderPreview(): Promise<void> {
    const rawTableMd = serializeMarkdownTable({
      before: '',
      after: '',
      headers: this._table.headers,
      alignments: this._table.alignments,
      rows: this._table.rows
    });

    const previewMd = this._isRtl
      ? `<div dir="rtl">\n\n${rawTableMd}\n\n</div>`
      : rawTableMd;

    if (this._rendermime) {
      try {
        if (!this._previewRenderer) {
          this._previewRenderer = this._rendermime.createRenderer('text/markdown');
          this._previewHost.innerHTML = '';
          this._previewHost.appendChild(this._previewRenderer.node);
        }
        const model = new MimeModel({
          data: { 'text/markdown': previewMd }
        });
        await this._previewRenderer.renderModel(model);
        if (this._rendermime.latexTypesetter) {
          await Promise.resolve(
            this._rendermime.latexTypesetter.typeset(this._previewRenderer.node)
          );
        }
        this._previewHost.dir = this._isRtl ? 'rtl' : 'ltr';
        return;
      } catch {
        // Fall through to clean HTML preview fallback if renderer fails
      }
    }

    this._renderFallbackPreview();
  }

  private _renderFallbackPreview(): void {
    this._previewHost.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.dir = this._isRtl ? 'rtl' : 'ltr';

    const table = document.createElement('table');
    table.className = 'jp-jupyter-table-fallback-preview';

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    for (const h of this._table.headers) {
      const th = document.createElement('th');
      th.textContent = h;
      headTr.appendChild(th);
    }
    thead.appendChild(headTr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const row of this._table.rows) {
      const tr = document.createElement('tr');
      for (let c = 0; c < this._table.headers.length; c++) {
        const td = document.createElement('td');
        td.textContent = row[c] ?? '';
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    wrapper.appendChild(table);
    this._previewHost.appendChild(wrapper);
  }
}

export function getAlignmentOptions(): ColumnAlignment[] {
  return ['none', 'left', 'center', 'right'];
}
