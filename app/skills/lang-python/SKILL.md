---
name: lang-python
description: Python environment, uv/poetry/pipenv runner selection, pytest, ruff, and Windows shim conventions.
---

# Python Workflow Conventions

1. **Match the lockfile runner**:
   - `uv.lock` -> `uv run pytest`, `uv run ruff check`
   - `poetry.lock` -> `poetry run pytest`, `poetry run ruff check`
   - `Pipfile.lock` -> `pipenv run pytest`
   - No lockfile -> prefer `pytest` or `python -m pytest`.
2. **Windows shim caveat**: bare `pytest` / `ruff` / `poetry` may live in a virtualenv or `.cmd` shim. If missing on `PATH`, fall back to `python -m pytest`.
3. **Lint & types**: prefer `ruff check` (fallback `flake8`), and `mypy` / `pyright` when configured in `pyproject.toml`.
4. **Never leak secrets or bypass sandbox**: do not wrap arbitrary shell commands inside `uv run` / `poetry run` or `python -c`.
