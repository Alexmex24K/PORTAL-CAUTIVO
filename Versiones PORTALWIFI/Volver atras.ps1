# =====================================================================
# PORTALWIFI - Volver a la version anterior en el servidor
# =====================================================================
# Uso (clic derecho -> Ejecutar con PowerShell, o desde una consola):
#   .\Volver atras.ps1                   muestra las versiones instaladas en
#                                        el servidor, deja elegir a cual volver
#                                        y pide confirmacion
#   .\Volver atras.ps1 1.8.0             vuelve directo a esa version
#   .\Volver atras.ps1 --con-datos       vuelve a la inmediatamente anterior y
#                                        ademas devuelve la base de datos a
#                                        como estaba antes de la actualizacion
#                                        (SE PIERDE lo que paso desde entonces;
#                                        pide escribir RESTAURAR)
#
# Pide la contrasena de root del servidor. Tarda unos segundos: la version
# anterior ya esta instalada en el servidor, no se recompila nada.
#
# Lo mismo se puede hacer entrando al servidor y escribiendo:
#   portalwifi volver-atras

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

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$argumentos = ($args | ForEach-Object { "$_" }) -join " "

Write-Host "========================================================"
Write-Host "  Volver atras PORTALWIFI en el servidor $servidor"
Write-Host "========================================================"
Write-Host "  (pide la contrasena de $usuario)" -ForegroundColor Cyan
& ssh.exe -t -o StrictHostKeyChecking=accept-new "${usuario}@${servidor}" "portalwifi volver-atras $argumentos"
Write-Host ""
try { Read-Host "Presiona Enter para cerrar" | Out-Null } catch {}
