# jupyter_tables

Visual Markdown table editor with LaTeX quick-insert helpers and automatic RTL/LTR text support for JupyterLab 4 and Notebook 7.

## Features

- **Visual Grid Editor:** Edit existing Markdown pipe tables or insert new ones from the **`Table`** toolbar button, **`Alt+Shift+T`**, or the **`Edit Table`** button shown above rendered Markdown tables.
- **Seamless RTL & Math Editing:** Automatically sets `dir="rtl"` for Hebrew/Arabic inputs and `dir="ltr"` for `$...$` math and numeric inputs, with a toolbar toggle for overall table direction (`Direction: LTR` / `Direction: RTL`).
- **LaTeX Quick-Insert Bar:** One-click insertion of `±`, `Val ± Err` (`$\pm{}$`), `\times 10^{}`, fractions, square roots, superscripts/subscripts, Greek symbols, and `$...$` math wrapping.
- **Spreadsheet Paste & Keyboard Navigation:** Paste multi-cell TSV from Excel, Google Sheets, or Tracker; navigate with `Tab`, `Shift+Tab`, `Enter`, and arrow keys.
- **Live Preview:** Real-time MathJax-enabled Markdown preview while editing.
- **Standard `.ipynb` Output:** Saves clean, standard Markdown pipe tables directly inside the notebook cell so notebooks remain readable anywhere without the extension.
