import {
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';
import { Dialog, ToolbarButton, showDialog } from '@jupyterlab/apputils';
import { MarkdownCell } from '@jupyterlab/cells';
import { DocumentRegistry } from '@jupyterlab/docregistry';
import {
  INotebookModel,
  INotebookTracker,
  NotebookActions,
  NotebookPanel
} from '@jupyterlab/notebook';
import { IRenderMimeRegistry } from '@jupyterlab/rendermime';
import { LabIcon } from '@jupyterlab/ui-components';
import { DisposableDelegate, IDisposable } from '@lumino/disposable';
import {
  createStarterTable,
  TableEditorModalWidget
} from './tableEditorModal';
import {
  ParsedMarkdownTable,
  parseMarkdownTable,
  serializeMarkdownTable
} from './tableParser';

const PLUGIN_ID = 'jupyter_tables:plugin';
const COMMAND_ID = 'jupyter_tables:open-editor';

const TABLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16">
  <path fill="currentColor" d="M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 2v3h16V5H4zm0 5v4h5v-4H4zm7 0v4h4v-4h-4zm6 0v4h3v-4h-3zm-13 6v3h5v-3H4zm7 0v3h4v-3h-4zm6 0v3h3v-3h-3z"/>
</svg>`;

const tableEditIcon = new LabIcon({
  name: 'jupyter_tables:table-icon',
  svgstr: TABLE_ICON_SVG
});

function setCellMarkdownSource(cell: MarkdownCell, md: string): void {
  cell.model.sharedModel.setSource(md);
  cell.rendered = true;
}

async function openTableEditorForNotebook(
  panel: NotebookPanel,
  rendermime: IRenderMimeRegistry | null
): Promise<void> {
  const notebook = panel.content;
  const activeCell = notebook.activeCell;
  const source = activeCell?.model.sharedModel.getSource() ?? '';
  const isMarkdown = activeCell?.model.type === 'markdown';
  const parsed = isMarkdown ? parseMarkdownTable(source) : null;

  const willEditExistingCell = Boolean(
    isMarkdown && (parsed !== null || source.trim() === '')
  );
  const initialTable: ParsedMarkdownTable = parsed ?? createStarterTable();

  const body = new TableEditorModalWidget(initialTable, rendermime);
  const dialog = new Dialog({
    title: 'Markdown Table Editor',
    body,
    buttons: [
      Dialog.cancelButton({ label: 'Cancel' }),
      Dialog.okButton({ label: 'Save' })
    ],
    defaultButton: 1
  });
  dialog.addClass('jp-jupyter-table-dialog');

  const result = await dialog.launch();
  if (!result.button.accept || !result.value) {
    return;
  }

  const serialized = serializeMarkdownTable(result.value);

  if (willEditExistingCell && activeCell instanceof MarkdownCell) {
    setCellMarkdownSource(activeCell, serialized);
    return;
  }

  NotebookActions.insertBelow(notebook);
  NotebookActions.changeCellType(notebook, 'markdown');
  const insertedCell = notebook.activeCell;
  if (insertedCell instanceof MarkdownCell) {
    setCellMarkdownSource(insertedCell, serialized);
  } else if (insertedCell) {
    insertedCell.model.sharedModel.setSource(serialized);
  }
}

function attachCellEditButtons(
  panel: NotebookPanel,
  openForPanel: () => void
): IDisposable {
  const refreshButtons = (): void => {
    const cells = panel.content.widgets;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (!(cell instanceof MarkdownCell)) {
        continue;
      }
      const outputNode = cell.node.querySelector('.jp-MarkdownOutput') as HTMLElement | null;
      if (!outputNode) {
        continue;
      }
      const hasTable = Boolean(outputNode.querySelector('table'));
      const existingBtn = outputNode.querySelector('.jp-jupyter-table-edit-btn');

      if (hasTable && !existingBtn) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'jp-jupyter-table-edit-btn';
        btn.textContent = 'Edit Table';
        btn.title = 'Open visual table editor (Alt+Shift+T)';
        btn.addEventListener('mousedown', e => {
          e.preventDefault();
          e.stopPropagation();
        });
        btn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          const idx = panel.content.widgets.indexOf(cell);
          if (idx >= 0) {
            panel.content.activeCellIndex = idx;
          }
          openForPanel();
        });
        outputNode.insertBefore(btn, outputNode.firstChild);
      } else if (!hasTable && existingBtn) {
        existingBtn.remove();
      }
    }
  };

  let rafPending = false;
  const scheduleRefresh = (): void => {
    if (rafPending) {
      return;
    }
    rafPending = true;
    window.requestAnimationFrame(() => {
      rafPending = false;
      refreshButtons();
    });
  };

  const observer = new MutationObserver(() => {
    scheduleRefresh();
  });
  observer.observe(panel.content.node, {
    childList: true,
    subtree: true
  });

  void panel.revealed.then(() => {
    scheduleRefresh();
  });

  return new DisposableDelegate(() => {
    observer.disconnect();
  });
}

class TableToolbarExtension
  implements DocumentRegistry.IWidgetExtension<NotebookPanel, INotebookModel>
{
  constructor(
    private _app: JupyterFrontEnd,
    private _rendermime: IRenderMimeRegistry | null
  ) {}

  createNew(panel: NotebookPanel): IDisposable {
    const button = new ToolbarButton({
      icon: tableEditIcon,
      label: 'Table',
      tooltip: 'Edit or insert Markdown table (Alt+Shift+T)',
      onClick: () => {
        void this._app.commands.execute(COMMAND_ID);
      }
    });
    button.addClass('jp-jupyter-table-toolbar-btn');

    const inserted = panel.toolbar.insertAfter('cellType', 'jupyterTables', button);
    if (!inserted) {
      panel.toolbar.addItem('jupyterTables', button);
    }

    const overlayDisposable = attachCellEditButtons(panel, () => {
      void openTableEditorForNotebook(panel, this._rendermime);
    });

    return new DisposableDelegate(() => {
      button.dispose();
      overlayDisposable.dispose();
    });
  }
}

const plugin: JupyterFrontEndPlugin<void> = {
  id: PLUGIN_ID,
  description:
    'Visual Markdown table editor with LaTeX quick-insert helpers and RTL support for JupyterLab 4 and Notebook 7.',
  autoStart: true,
  requires: [INotebookTracker],
  optional: [IRenderMimeRegistry],
  activate: (
    app: JupyterFrontEnd,
    tracker: INotebookTracker,
    rendermime: IRenderMimeRegistry | null
  ) => {
    app.commands.addCommand(COMMAND_ID, {
      label: 'Edit / Insert Markdown Table',
      caption: 'Open visual Markdown table editor for the active notebook cell',
      icon: tableEditIcon,
      isEnabled: () => Boolean(tracker.currentWidget),
      execute: async () => {
        const panel = tracker.currentWidget;
        if (!panel) {
          await showDialog({
            title: 'Markdown Table Editor',
            body: 'Open a notebook to edit or insert a table.',
            buttons: [Dialog.okButton({ label: 'Close' })]
          });
          return;
        }
        await openTableEditorForNotebook(panel, rendermime);
      }
    });

    app.commands.addKeyBinding({
      command: COMMAND_ID,
      keys: ['Alt Shift T'],
      selector: '.jp-Notebook'
    });

    app.docRegistry.addWidgetExtension(
      'Notebook',
      new TableToolbarExtension(app, rendermime)
    );
  }
};

export default plugin;
