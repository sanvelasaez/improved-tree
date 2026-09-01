# Instalador de Improved Tree para webtrees 2.2.x (Windows PowerShell).
#
# Desde la raíz de la instalación de webtrees:
#   iwr -useb https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.ps1 | iex
#
# O indicando la ruta de webtrees:
#   & ([scriptblock]::Create((iwr -useb https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.ps1))) 'C:\ruta\a\webtrees'
#
# Descarga el módulo YA COMPILADO (rama `dist`, ~550 KB) en
# modules_v4\improved-tree. No necesita git, Node ni build. Ejecutarlo de
# nuevo actualiza el módulo. Requiere Windows 10+ (trae tar.exe).

param([string]$Root = '.')

$ErrorActionPreference = 'Stop'
$url = 'https://github.com/sanvelasaez/improved-tree/archive/refs/heads/dist.tar.gz'

if (-not (Test-Path (Join-Path $Root 'modules_v4'))) {
    Write-Error ("No encuentro 'modules_v4' en '$Root'. Ejecuta el comando desde la raiz de tu webtrees " +
        "o pasa la ruta como argumento (ver cabecera de este script).")
    exit 1
}

$dest = Join-Path $Root 'modules_v4\improved-tree'
Write-Host "Instalando Improved Tree en $dest ..."
New-Item -ItemType Directory -Force -Path $dest | Out-Null

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) 'improved-tree-dist.tar.gz'
Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tmp
tar -xzf $tmp --strip-components=1 -C $dest
Remove-Item $tmp -Force

Write-Host 'Instalado.'
Write-Host "Ultimo paso, en webtrees: Control panel -> Modules -> All modules -> activar 'Improved Tree'."
