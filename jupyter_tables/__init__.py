"""JupyterLab 4 / Notebook 7 prebuilt extension for visual Markdown table editing."""

from __future__ import annotations

__version__ = "0.2.0"


def _jupyter_labextension_paths() -> list[dict[str, str]]:
    """Return metadata for locating the prebuilt JupyterLab extension."""
    return [
        {
            "src": "labextension",
            "dest": "jupyter_tables",
        }
    ]
