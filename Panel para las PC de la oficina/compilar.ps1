# Compila panel-portalwifi-servidor.ps1 a "Panel PORTALWIFI (servidor).exe".
# Requiere el modulo ps2exe (Install-Module ps2exe -Scope CurrentUser).
#
# Hay que volver a compilar si cambia la IP del servidor o la huella de su
# certificado (por ejemplo, al reinstalarlo). Para cambiar solo la IP sin
# compilar alcanza con un archivo servidor.txt junto al .exe.

$aqui = $PSScriptRoot
$icono = Join-Path $aqui "..\entorno de pruebas\portalwifi.ico"

Invoke-ps2exe -inputFile (Join-Path $aqui "panel-portalwifi-servidor.ps1") `
    -outputFile (Join-Path $aqui "Panel PORTALWIFI (servidor).exe") `
    -iconFile $icono `
    -title "Panel PORTALWIFI" `
    -description "Abre el panel de PORTALWIFI del servidor" `
    -company "PortalWifi" -product "PORTALWIFI" -version "1.7.5.0"
