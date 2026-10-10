# =====================================================================
# PORTALWIFI - Publicar una version en el servidor
# =====================================================================
# Arma el paquete de una version ya guardada en git (una etiqueta como
# v1.8.0), lo manda al servidor y lo instala con "portalwifi actualizar".
#
# Uso (clic derecho -> Ejecutar con PowerShell, o desde una consola):
#   .\Publicar version.ps1            publica la ultima version guardada
#   .\Publicar version.ps1 v1.8.0     publica esa version
#
# Pide la contrasena de root del servidor (dos veces: una para mandar el
# paquete y otra para instalarlo). No queda guardada en ningun lado.
#
# Solo se publica lo que esta GUARDADO en git con su etiqueta, nunca lo que
# hay en la carpeta sin guardar: asi siempre se sabe exactamente que codigo
# corre en el servidor, y se puede volver a el.
#
# Si la version nueva no responde despues de instalarla, SOLO SE AVISA: no se
# vuelve atras sola. Para volver, "Volver atras.ps1" (ver LEEME.txt).

param([string]$Version = "")

# La IP del servidor sale de "servidor.txt", en esta misma carpeta (primera
# linea). Si no esta, se pregunta una vez y se guarda para la proxima.
$archivoServidor = Join-Path $PSScriptRoot "servidor.txt"
$servidor = ""
if (Test-Path $archivoServidor) {
    $servidor = (@(Get-Content $archivoServidor | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith("#") }) | Select-Object -First 1)
}
if (-not $servidor) {
    $servidor = (Read-Host "IP del servidor de PORTALWIFI").Trim()
    if ($servidor) { Set-Content -Path $archivoServidor -Value $servidor -Encoding ascii }
}
if (-not $servidor) { Write-Host "Falta la IP del servidor." -ForegroundColor Red; exit 1 }
$usuario = "root"

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

function Fin([int]$codigo) {
    Write-Host ""
    try { Read-Host "Presiona Enter para cerrar" | Out-Null } catch {}
    exit $codigo
}

try {
    if (-not $Version) {
        $Version = (git describe --tags --abbrev=0).Trim()
    }
    git rev-parse -q --verify "refs/tags/$Version" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "No existe la version '$Version' en git. Versiones: $((git tag --sort=-v:refname | Select-Object -First 5) -join ', ')" }

    Write-Host "========================================================"
    Write-Host "  Publicar PORTALWIFI $Version en el servidor $servidor"
    Write-Host "========================================================"

    $paquete = Join-Path $env:TEMP "portalwifi-$Version.tar.gz"
    # core.autocrlf=false: los archivos salen tal cual estan guardados (con
    # finales de linea de Linux), no convertidos a los de Windows.
    git -c core.autocrlf=false archive --format=tar.gz -o $paquete $Version portalwifi
    if ($LASTEXITCODE -ne 0) { throw "No se pudo armar el paquete." }
    Write-Host ("  Paquete: {0} ({1} KB)" -f $paquete, [math]::Round((Get-Item $paquete).Length / 1KB))

    Write-Host ""
    Write-Host "  Mandando el paquete (pide la contrasena de $usuario)..." -ForegroundColor Cyan
    & scp.exe -o StrictHostKeyChecking=accept-new $paquete "${usuario}@${servidor}:/root/"
    if ($LASTEXITCODE -ne 0) { throw "No se pudo mandar el paquete al servidor." }

    Write-Host ""
    Write-Host "  Instalando (pide la contrasena otra vez)..." -ForegroundColor Cyan
    & ssh.exe -t "${usuario}@${servidor}" "portalwifi actualizar /root/portalwifi-$Version.tar.gz; r=`$?; rm -f /root/portalwifi-$Version.tar.gz; exit `$r"
    $r = $LASTEXITCODE
    Remove-Item $paquete -ErrorAction SilentlyContinue
    if ($r -ne 0) { throw "La instalacion no termino bien (mira los mensajes de arriba). Si la version nueva quedo en uso y no responde, para volver: 'Volver atras.ps1'." }
    Write-Host ""
    Write-Host "  Publicada la version $Version." -ForegroundColor Green
    Fin 0
} catch {
    Write-Host ""
    Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
    Fin 1
}
