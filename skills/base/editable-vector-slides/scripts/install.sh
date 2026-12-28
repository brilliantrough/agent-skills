#!/usr/bin/env bash
# editable-vector-slides setup: prepare isolated Python dependencies (uv preferred), verify system tools, run smoke test.
# Idempotent; safe to re-run. Never modifies system Python with --break-system-packages.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGES=(python-pptx Pillow fonttools lxml)

fail=0
note() { printf '%s\n' "$*"; }

if [ -n "${PYTHON:-}" ]; then
  PY_BIN="$PYTHON"
  note "[1/3] Python packages (explicit PYTHON=$PY_BIN: $($PY_BIN --version 2>&1))..."
  "$PY_BIN" -m pip install --quiet --upgrade "${PACKAGES[@]}" 2>/dev/null \
    || "$PY_BIN" -m pip install --quiet --user "${PACKAGES[@]}" 2>/dev/null \
    || { note "  FAIL: pip install failed in $PY_BIN; install uv or activate a writable venv"; fail=1; }
elif command -v uv >/dev/null 2>&1; then
  VENV_DIR="${EDITABLE_SLIDES_VENV:-$HERE/.venv}"
  note "[1/3] Python packages via isolated uv venv ($VENV_DIR)..."
  [ -x "$VENV_DIR/bin/python" ] || uv venv --quiet "$VENV_DIR"
  PY_BIN="$VENV_DIR/bin/python"
  uv pip install --quiet --python "$PY_BIN" "${PACKAGES[@]}" \
    || { note "  FAIL: uv pip install failed"; fail=1; }
else
  PY_BIN=python3
  note "[1/3] Python packages ($($PY_BIN --version 2>&1); install uv for isolated venv)..."
  "$PY_BIN" -m pip install --quiet --user "${PACKAGES[@]}" 2>/dev/null \
    || { note "  FAIL: pip --user failed (PEP 668 externally managed); install uv or pass PYTHON=<venv>/bin/python"; fail=1; }
fi

if [ "$fail" -eq 0 ]; then
  "$PY_BIN" - <<'EOF' || fail=1
import importlib.util
missing = [m for m in ('lxml', 'pptx', 'PIL', 'fontTools') if not importlib.util.find_spec(m)]
assert not missing, f'import check failed: {missing}'
print('  OK: lxml, python-pptx, Pillow, fontTools')
EOF
fi

note "[2/3] System tools..."
hint() { note "  MISSING: $1  →  Debian/Ubuntu: sudo apt install $2   Fedora: sudo dnf install $3   macOS: brew install $4"; fail=1; }
any_of() { for b in "$@"; do command -v "$b" >/dev/null 2>&1 && { note "  OK: $b ($(command -v "$b"))"; return 0; }; done; return 1; }

# rsvg-convert covers --format pdf (and PPTX without soft-shadow SMask); Chrome/Chromium covers full PPTX shadow SMask rendering.
any_of google-chrome chromium chromium-browser rsvg-convert \
  || hint "SVG->PDF renderer (Chrome/Chromium or rsvg-convert)" "librsvg2-bin chromium-browser" "librsvg2-tools chromium" "librsvg --cask chromium"
if ! any_of google-chrome chromium chromium-browser >/dev/null 2>&1 && command -v rsvg-convert >/dev/null 2>&1; then
  note "  NOTE: Chrome/Chromium not installed; --format pdf works via rsvg-convert (install Chromium if PPTX Gaussian-shadow SMask extraction is needed)"
fi
if any_of inkscape usvg >/dev/null 2>&1; then
  note "  OK: optional --normalize tool ($(command -v inkscape || command -v usvg))"
else
  note "  OPTIONAL: install inkscape (preserves <text>) or usvg (text-free SVGs) to enable --normalize"
fi
for b in mutool pdfimages pdftoppm; do
  case "$b" in
    mutool)   command -v mutool    >/dev/null && note "  OK: mutool"    || hint mutool mupdf-tools mupdf mupdf ;;
    pdfimages|pdftoppm) command -v "$b" >/dev/null && note "  OK: $b" || hint "$b" poppler-utils poppler poppler ;;
  esac
done
command -v soffice >/dev/null 2>&1 || command -v libreoffice >/dev/null 2>&1 \
  && note "  OK: LibreOffice ($(command -v soffice || command -v libreoffice))" \
  || hint LibreOffice libreoffice libreoffice-fresh "--cask libreoffice"

note "[3/3] Smoke test..."
if "$PY_BIN" "$HERE/check.py" >/dev/null 2>&1; then
  note "  OK: check.py passed"
else
  note "  FAIL: check.py failed (requires full PDF+LibreOffice toolchain)"; fail=1
fi

if [ "$fail" -eq 0 ]; then
  note "SETUP OK — convert with: $PY_BIN $HERE/convert.py input.svg --format both --output-dir out"
else
  note "SETUP INCOMPLETE — install the missing items above, then re-run this script."
fi
exit "$fail"
