# =====================================================================
# Arma el paquete de instalación para llevar al servidor Linux
# =====================================================================
# AVISO: es el empaquetador ANTERIOR (usa el instalador de 'Instalacion').
# Para una empresa nueva usar Instalador-SUSE\Crear-paquete-vacio.ps1;
# ver CLIENTE-NUEVO.md.
#
# Deja una sola carpeta "PORTALWIFI" lista para copiar al pendrive. Adentro
# van los scripts, los accesos directos y el sistema. En el servidor esa
# carpeta se copia a /opt y se instala con doble clic.
#
# El paquete se arma FUERA del repositorio, en:
#     Escritorio\PORTALWIFI-paquete\PORTALWIFI
#
# Tiene que ser afuera. Windows no distingue mayúsculas de minúsculas en
# los nombres de carpeta, así que una carpeta "PORTALWIFI" creada dentro de
# "Desktop\PORTALWIFI" ES la carpeta "portalwifi" del proyecto: armar el
# paquete ahí adentro borraría el proyecto. Más abajo hay una comprobación
# que aborta si por lo que sea el destino termina cayendo dentro del
# origen.
#
# QUÉ NO VIAJA
# Copiar la carpeta de trabajo entera son cientos de megas que el servidor
# no necesita, y algunas cosas directamente no deben salir de esta PC:
#   - node_modules   las librerías; el instalador las descarga de nuevo
#   - dist           lo ya compilado; se vuelve a compilar en el servidor
#   - .git           el historial del repositorio
#   - .env           las contraseñas de ESTA PC; el servidor arma las suyas
#   - nginx/ssl      el certificado de ESTA PC; el servidor genera el propio
#   - Logs           archivos con cédulas y teléfonos de clientes reales

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$raiz = $PSScriptRoot
$origenProyecto = Join-Path $raiz "portalwifi"
$origenInstalador = Join-Path $raiz "Instalacion"

$carpetaPaquete = Join-Path (Split-Path $raiz -Parent) "PORTALWIFI-paquete"
$salida = Join-Path $carpetaPaquete "PORTALWIFI"

# Archivo suelto que marca la carpeta como generada por este script. Solo se
# borra automáticamente lo que tenga esta marca; cualquier otra cosa se
# respeta y el script se detiene.
$marca = ".paquete-portalwifi"

$excluirCarpetas = @("node_modules", "dist", ".git", "Logs")
$excluirArchivos = @(".env", "*.tsbuildinfo", "vite.config.js", "vite.config.d.ts")

function Escribir($texto, $color = "Gray") { Write-Host "  $texto" -ForegroundColor $color }

function EsSubcarpetaDe($posibleHija, $posiblePadre) {
    # Compara rutas normalizadas. En Windows la comparación va sin distinguir
    # mayúsculas, que es justamente lo que dejó pasar el problema anterior.
    $a = [System.IO.Path]::GetFullPath($posibleHija).TrimEnd('\') + '\'
    $b = [System.IO.Path]::GetFullPath($posiblePadre).TrimEnd('\') + '\'
    return $a.StartsWith($b, [System.StringComparison]::OrdinalIgnoreCase)
}

function Pausa {
    Write-Host ""
    Write-Host "  Presioná cualquier tecla para cerrar..." -ForegroundColor Cyan
    try { [System.Console]::ReadKey($true) | Out-Null }
    catch { try { [System.Console]::In.ReadLine() | Out-Null } catch {} }
}

Write-Host ""
Write-Host "========================================================"
Write-Host "  PORTALWIFI  -  Armando el paquete de instalación"
Write-Host "========================================================"
Write-Host ""

try {
    if (-not (Test-Path $origenProyecto)) { throw "No encontré la carpeta 'portalwifi' en $raiz" }
    if (-not (Test-Path $origenInstalador)) { throw "No encontré la carpeta 'Instalacion' en $raiz" }

    # --- Red de seguridad: el destino no puede tocar al origen ---
    if ((EsSubcarpetaDe $salida $raiz) -or (EsSubcarpetaDe $raiz $salida)) {
        throw "El destino ($salida) está dentro del proyecto ($raiz). Armar el paquete ahí borraría el proyecto."
    }

    # --- Preparar la carpeta de salida ---
    if (Test-Path $salida) {
        if (-not (Test-Path (Join-Path $salida $marca))) {
            throw "Ya existe $salida y no la creó este script. Revisala y borrala a mano si no la necesitás."
        }
        Escribir "Borrando el paquete anterior..." "DarkGray"
        Remove-Item $salida -Recurse -Force
    }
    New-Item -ItemType Directory -Path $salida -Force | Out-Null
    Set-Content -Path (Join-Path $salida $marca) -Value "Generado por Crear paquete de instalacion.ps1" -Encoding utf8

    # --- Scripts y accesos directos, en la raíz del paquete ---
    Escribir "Copiando el instalador..."
    Get-ChildItem $origenInstalador -File | ForEach-Object {
        Copy-Item $_.FullName -Destination $salida
    }

    # --- El sistema, dentro de "sistema/" ---
    Escribir "Copiando el sistema (sin librerías ni datos locales)..."
    $destinoSistema = Join-Path $salida "sistema"

    # robocopy es mucho más rápido que Copy-Item para miles de archivos y
    # permite saltear carpetas enteras sin recorrerlas.
    $argumentos = @(
        $origenProyecto, $destinoSistema, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
        "/XD"
    ) + $excluirCarpetas + @("/XF") + $excluirArchivos

    $null = robocopy @argumentos
    # robocopy devuelve 0-7 en casos normales; 8 o más es error real.
    if ($LASTEXITCODE -ge 8) { throw "Falló la copia (robocopy devolvió $LASTEXITCODE)" }

    # El certificado es de ESTA PC: no sirve en el servidor y encima lo
    # confundiría, porque el instalador saltea la generación si encuentra uno.
    $ssl = Join-Path $destinoSistema "nginx\ssl"
    if (Test-Path $ssl) {
        Get-ChildItem $ssl -File | Where-Object { $_.Name -ne ".gitkeep" } | Remove-Item -Force
    }

    # La carpeta Logs tiene que existir, pero vacía.
    $logs = Join-Path $destinoSistema "Logs"
    if (-not (Test-Path $logs)) { New-Item -ItemType Directory -Path $logs | Out-Null }

    # --- Finales de línea de los archivos que ejecuta Linux ---
    #
    # Windows termina las líneas con CR+LF. Un script .sh con CR+LF no arranca
    # en Linux, y el error no dice nada útil: el shebang queda como "#!/bin/sh\r",
    # el kernel busca un intérprete llamado "/bin/sh\r" y responde
    #     exec ./instalar.sh: no such file or directory
    # señalando un archivo que sí existe. En los .desktop de GNOME el "\r" se
    # pega al final de la línea Exec= y el doble clic no hace nada.
    #
    # El repositorio ya tiene .gitattributes para esto, pero el paquete se arma
    # copiando archivos del disco, no sacándolos de git: si alguno llegó con
    # CR+LF por cualquier motivo, viajaría roto. Se normaliza acá y punto.
    Escribir "Normalizando finales de línea de los archivos de Linux..."
    $aNormalizar = @()
    $aNormalizar += Get-ChildItem $salida -Recurse -File -Include "*.sh", "*.desktop", "Dockerfile", "*.conf", "*.rsc" -ErrorAction SilentlyContinue
    $convertidos = 0
    foreach ($archivo in $aNormalizar) {
        $texto = [System.IO.File]::ReadAllText($archivo.FullName)
        if ($texto.Contains("`r`n")) {
            # Sin BOM: un BOM antes del "#!" tiene el mismo efecto que el CR.
            [System.IO.File]::WriteAllText($archivo.FullName, $texto.Replace("`r`n", "`n"), [System.Text.UTF8Encoding]::new($false))
            $convertidos++
        }
    }
    Escribir ("Archivos revisados: " + $aNormalizar.Count + ", convertidos: " + $convertidos) "DarkGray"

    # --- Verificación: que no viaje nada que no deba ---
    Write-Host ""
    Escribir "Comprobando que no se cuele nada indebido..."
    $problemas = @()
    if (Test-Path (Join-Path $destinoSistema ".env")) { $problemas += ".env (contraseñas de esta PC)" }
    Get-ChildItem $destinoSistema -Recurse -Directory -Filter "node_modules" -ErrorAction SilentlyContinue |
        ForEach-Object { $problemas += "node_modules en $($_.FullName)" }
    Get-ChildItem $destinoSistema -Recurse -File -Include "*.zip", "*.key", "*.crt", "*.pem" -ErrorAction SilentlyContinue |
        ForEach-Object { $problemas += "archivo con datos locales: $($_.FullName)" }

    # Y que sí esté lo imprescindible.
    foreach ($obligatorio in @("docker-compose.yml", "backend\package.json", "frontend\package.json", "captive-portal\index.html")) {
        if (-not (Test-Path (Join-Path $destinoSistema $obligatorio))) { $problemas += "FALTA $obligatorio" }
    }
    foreach ($obligatorio in @("instalar.sh", "desinstalar.sh", "INSTALAR-PORTALWIFI.desktop", "DESINSTALAR-PORTALWIFI.desktop", "mikrotik-hex-s.rsc")) {
        if (-not (Test-Path (Join-Path $salida $obligatorio))) { $problemas += "FALTA $obligatorio" }
    }

    # Ningún archivo que ejecute Linux puede quedar con CR+LF.
    foreach ($archivo in $aNormalizar) {
        if ([System.IO.File]::ReadAllText($archivo.FullName).Contains("`r`n")) {
            $problemas += "quedó con finales de línea de Windows: $($archivo.Name)"
        }
    }

    if ($problemas.Count -gt 0) {
        Write-Host ""
        Escribir "PROBLEMAS ENCONTRADOS:" "Red"
        $problemas | ForEach-Object { Escribir " - $_" "Red" }
        throw "El paquete no quedó bien."
    }
    Escribir "Todo correcto." "Green"

    # --- Resumen ---
    $tamano = (Get-ChildItem $salida -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB
    $archivos = (Get-ChildItem $salida -Recurse -File).Count

    Write-Host ""
    Write-Host "========================================================"
    Write-Host "  PAQUETE LISTO"
    Write-Host "--------------------------------------------------------"
    Escribir ("Carpeta:  " + $salida)
    Escribir ("Tamaño:   " + [math]::Round($tamano, 1) + " MB  (" + $archivos + " archivos)")
    Write-Host "========================================================"
    Write-Host ""
    Write-Host "  Qué hacer ahora:" -ForegroundColor Cyan
    Write-Host "    1. Copiar la carpeta PORTALWIFI al pendrive."
    Write-Host "    2. En el servidor, copiarla a /opt/"
    Write-Host "    3. Clic derecho en INSTALAR-PORTALWIFI -> Permitir ejecución"
    Write-Host "    4. Doble clic en INSTALAR-PORTALWIFI"
}
catch {
    Write-Host ""
    Escribir "ERROR: $($_.Exception.Message)" "Red"
    Pausa
    exit 1
}

Pausa
