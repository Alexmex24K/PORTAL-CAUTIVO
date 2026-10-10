# =====================================================================
# PORTALWIFI - Paquete de instalacion VACIO (para una empresa nueva)
# =====================================================================
# Clic derecho -> Ejecutar con PowerShell. Arma el paquete sin datos (ni
# clientes ni publicidad) en Escritorio\PORTALWIFI-paquete-vacio\PORTALWIFI.
# No hace falta tener Docker ni el sistema corriendo. Es Crear-paquete.ps1
# con la opcion -Vacio; ver los detalles ahi.
& (Join-Path $PSScriptRoot "Crear-paquete.ps1") -Vacio
exit $LASTEXITCODE
