# Instalador de Improved Tree para webtrees 2.2.x (Windows PowerShell 5.1+).
#
# Desde la raíz de la instalación de webtrees:
#   iwr -useb https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.ps1 | iex
#
# Indicando la ruta de webtrees y, opcionalmente, una versión concreta:
#   & ([scriptblock]::Create((iwr -useb https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.ps1))) 'C:\ruta\a\webtrees'
#   & ([scriptblock]::Create((iwr -useb .../install.ps1))) 'C:\ruta\a\webtrees' 1.7.2
#
# Descarga el módulo YA COMPILADO (asset improved-tree.zip de la última GitHub
# Release, ~130 KB) en modules_v4\improved-tree. No necesita git, Node ni
# build. Ejecutarlo de nuevo actualiza el módulo: sustituye la carpeta entera
# (las preferencias viven en la base de datos de webtrees).

param(
    [string]$Root = '.',
    [string]$Version = 'latest'
)

$ErrorActionPreference = 'Stop'
$repo = 'sanvelasaez/improved-tree'

if ($Version -eq 'latest') {
    $url = "https://github.com/$repo/releases/latest/download/improved-tree.zip"
} else {
    $url = "https://github.com/$repo/releases/download/v$($Version.TrimStart('v'))/improved-tree.zip"
}
# Para pruebas: $env:IMPROVED_TREE_URL apunta a otro paquete.
if ($env:IMPROVED_TREE_URL) { $url = $env:IMPROVED_TREE_URL }

$modules = Join-Path $Root 'modules_v4'
if (-not (Test-Path $modules)) {
    throw ("No encuentro 'modules_v4' en '$Root'. Ejecuta el comando desde la raiz de tu webtrees " +
        "o pasa la ruta como argumento (ver cabecera de este script).")
}

$dest = Join-Path (Resolve-Path $modules) 'improved-tree'
# Se descarga y extrae en una carpeta temporal junto al destino: si algo falla
# el módulo instalado queda intacto y no se deja nada a medias.
$tmp = "$dest.tmp-$PID"
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
    # Windows PowerShell 5.1 puede negociar solo TLS 1.0; GitHub exige 1.2.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $zip = Join-Path $tmp 'improved-tree.zip'
    Write-Host "Descargando $url ..."
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
    } catch {
        throw ("No se pudo descargar el paquete ($($_.Exception.Message)). " +
            "Comprueba la conexion y que exista la release en https://github.com/$repo/releases")
    }

    try {
        Expand-Archive -Path $zip -DestinationPath $tmp -Force
    } catch {
        throw 'Lo descargado no es un zip valido (URL incorrecta o release incompleta?).'
    }
    Remove-Item $zip -Force
    $inner = Join-Path $tmp 'improved-tree'
    if (-not (Test-Path (Join-Path $inner 'module.php'))) {
        throw 'El paquete descargado no contiene improved-tree\module.php (URL incorrecta o release incompleta?).'
    }

    if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
    Move-Item $inner $dest
} finally {
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
}

Write-Host "Instalado Improved Tree en $dest"
Write-Host "Ultimo paso, en webtrees: Control panel -> Modules -> All modules -> activar 'Improved Tree'."
