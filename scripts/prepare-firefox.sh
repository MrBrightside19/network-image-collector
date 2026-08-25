#!/usr/bin/env bash
# Prepara una carpeta cargable en Firefox (about:debugging).
# Chrome sigue usando el manifest.json de la raíz.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/dist/firefox"

rm -rf "$OUT"
mkdir -p "$OUT"

EXCLUDES=(
  --exclude '.git/'
  --exclude 'dist/'
  --exclude 'node_modules/'
  --exclude '.DS_Store'
  --exclude 'manifest.json'
  --exclude 'manifest.firefox.json'
  --exclude 'scripts/'
  --exclude '.gitignore'
  --exclude 'nic-firefox.zip'
)

if command -v rsync >/dev/null 2>&1; then
  rsync -a "${EXCLUDES[@]}" "$ROOT/" "$OUT/"
else
  tar -C "$ROOT" \
    --exclude '.git' \
    --exclude 'dist' \
    --exclude 'node_modules' \
    --exclude '.DS_Store' \
    --exclude 'manifest.json' \
    --exclude 'manifest.firefox.json' \
    --exclude 'scripts' \
    --exclude '.gitignore' \
    --exclude 'nic-firefox.zip' \
    -cf - . | tar -C "$OUT" -xf -
fi

cp "$ROOT/manifest.firefox.json" "$OUT/manifest.json"

echo "Listo para Firefox:"
echo "  1. Abre about:debugging#/runtime/this-firefox"
echo "  2. Cargar complemento temporal"
echo "  3. Elige: $OUT/manifest.json"
echo
echo "Tras cambiar código, vuelve a ejecutar este script y pulsa Recargar en about:debugging."
