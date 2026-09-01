#!/bin/sh
# Instalador de Improved Tree para webtrees 2.2.x (Linux/macOS).
#
# Desde la raíz de la instalación de webtrees:
#   curl -fsSL https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.sh | sh
#
# O indicando la ruta de webtrees:
#   curl -fsSL https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.sh | sh -s -- /var/www/webtrees
#
# Descarga el módulo YA COMPILADO (rama `dist`, ~550 KB) en
# modules_v4/improved-tree. No necesita git, Node ni build. Ejecutarlo de
# nuevo actualiza el módulo.

set -e

ROOT="${1:-.}"
URL="https://github.com/sanvelasaez/improved-tree/archive/refs/heads/dist.tar.gz"

if [ ! -d "$ROOT/modules_v4" ]; then
  echo "ERROR: no encuentro 'modules_v4/' en '$ROOT'." >&2
  echo "Ejecuta el comando desde la raíz de tu webtrees, o pásala como argumento:" >&2
  echo "  curl -fsSL .../install.sh | sh -s -- /ruta/a/webtrees" >&2
  exit 1
fi

DEST="$ROOT/modules_v4/improved-tree"
echo "Instalando Improved Tree en $DEST ..."
mkdir -p "$DEST"

if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$URL" | tar -xz --strip-components=1 -C "$DEST"
elif command -v wget >/dev/null 2>&1; then
  wget -qO- "$URL" | tar -xz --strip-components=1 -C "$DEST"
else
  echo "ERROR: necesito curl o wget para descargar el módulo." >&2
  exit 1
fi

echo "Instalado."
echo "Último paso, en webtrees: Control panel -> Modules -> All modules -> activar 'Improved Tree'."
