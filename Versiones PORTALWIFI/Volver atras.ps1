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

$servidor = "192.168.1.204"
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
