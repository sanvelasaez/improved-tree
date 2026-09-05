#!/bin/sh
# Instalador de Improved Tree para webtrees 2.2.x (Linux/macOS).
#
# Desde la raíz de la instalación de webtrees:
#   curl -fsSL https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.sh | sh
#
# Indicando la ruta de webtrees y, opcionalmente, una versión concreta:
#   curl -fsSL .../install.sh | sh -s -- /var/www/webtrees
#   curl -fsSL .../install.sh | sh -s -- /var/www/webtrees 1.7.2
#
# Descarga el módulo YA COMPILADO (asset improved-tree.tar.gz de la última
# GitHub Release, ~130 KB) en modules_v4/improved-tree. No necesita git, Node
# ni build. Ejecutarlo de nuevo actualiza el módulo: sustituye la carpeta
# entera (las preferencias viven en la base de datos de webtrees).

set -e

REPO="sanvelasaez/improved-tree"
ROOT="${1:-.}"
VERSION="${2:-latest}"

if [ "$VERSION" = "latest" ]; then
  URL="https://github.com/$REPO/releases/latest/download/improved-tree.tar.gz"
else
  URL="https://github.com/$REPO/releases/download/v${VERSION#v}/improved-tree.tar.gz"
fi
# Para pruebas: IMPROVED_TREE_URL apunta a otro paquete.
URL="${IMPROVED_TREE_URL:-$URL}"

if [ ! -d "$ROOT/modules_v4" ]; then
  echo "ERROR: no encuentro 'modules_v4/' en '$ROOT'." >&2
  echo "Ejecuta el comando desde la raíz de tu webtrees, o pásala como argumento:" >&2
  echo "  curl -fsSL .../install.sh | sh -s -- /ruta/a/webtrees" >&2
  exit 1
fi

if command -v curl >/dev/null 2>&1; then
  DL="curl -fsSL -o"
elif command -v wget >/dev/null 2>&1; then
  DL="wget -qO"
else
  echo "ERROR: necesito curl o wget para descargar el módulo." >&2
  exit 1
fi

DEST="$ROOT/modules_v4/improved-tree"
# Se descarga y extrae en una carpeta temporal junto al destino: si algo falla
# el módulo instalado queda intacto y no se deja nada a medias.
TMP="$DEST.tmp-$$"
trap 'rm -rf "$TMP"' EXIT
rm -rf "$TMP"
mkdir -p "$TMP"

echo "Descargando $URL ..."
if ! $DL "$TMP/improved-tree.tar.gz" "$URL"; then
  echo "ERROR: no se pudo descargar el paquete." >&2
  echo "Comprueba la conexión y que exista la release en https://github.com/$REPO/releases" >&2
  exit 1
fi

if ! tar -xzf "$TMP/improved-tree.tar.gz" --strip-components=1 -C "$TMP" || [ ! -f "$TMP/module.php" ]; then
  echo "ERROR: lo descargado no es el paquete del módulo (¿URL incorrecta o release incompleta?)." >&2
  exit 1
fi
rm -f "$TMP/improved-tree.tar.gz"

rm -rf "$DEST"
mv "$TMP" "$DEST"

echo "Instalado Improved Tree en $DEST"
echo "Último paso, en webtrees: Control panel -> Modules -> All modules -> activar 'Improved Tree'."
