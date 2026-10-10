# =====================================================================
# PORTALWIFI - Arma el paquete de instalacion CON LOS DATOS ACTUALES
# =====================================================================
# Se ejecuta en la PC de Windows donde el sistema esta funcionando ahora
# mismo. Deja una carpeta lista para copiar a un pendrive y llevar al
# servidor Linux: openSUSE Leap 15.6 / 16.0 (sin licencia), o SUSE Linux
# Enterprise Server 15 si el servidor esta registrado.
#
# DIFERENCIA CON "Crear paquete de instalacion.ps1" (el de la raiz)
# -----------------------------------------------------------------
# Aquel arma un paquete VACIO: instala el sistema de cero, con la base de
# datos recien creada y sin un solo cliente. Sirve para una instalacion
# nueva en un local nuevo.
#
# Este arma un paquete CON LOS DATOS: se lleva una copia completa de la
# base de datos (clientes, telefonos, equipos, historial de sesiones,
# auditoria, configuracion) y los archivos de publicidad. El servidor
# queda exactamente como esta esta PC, no de cero.
#
# ESTE PAQUETE TIENE DATOS PERSONALES
# -----------------------------------
# Lleva cedulas y telefonos de clientes reales. Es el mismo cuidado que
# con los ZIP de registros depurados y las copias de seguridad:
#
#   - No se sube a ningun lado (ni correo, ni nube, ni repositorio).
#   - El pendrive no se presta ni se deja sobre un escritorio.
#   - Una vez instalado el servidor, se borra el pendrive.
#
# Por eso el paquete se arma FUERA del repositorio: para que no exista la
# posibilidad de que termine en un commit.
#
# QUE NO VIAJA
#   node_modules   las librerias; el instalador las descarga en el servidor
#   dist           lo ya compilado; se vuelve a compilar alla
#   .git           el historial del repositorio
#   .env           las contrasenas de ESTA PC; el servidor arma las suyas
#   nginx/ssl      el certificado de ESTA PC; el servidor genera el propio
#   Logs           ZIP de registros con datos de clientes
#
# MODO VACIO (-Vacio): CLIENTE NUEVO
# ----------------------------------
# Con -Vacio (o con "Crear-paquete-vacio.ps1", que lo llama asi) arma el
# paquete SIN DATOS: ni base de datos ni publicidad, y no hace falta que
# Docker este corriendo. El instalador, al no encontrar la carpeta datos/,
# hace una instalacion de cero y pide el usuario del panel. Es el que se usa
# para instalar en una empresa nueva. Este paquete no lleva datos personales.

param([switch]$Vacio)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$carpetaInstalador = $PSScriptRoot
$raiz              = Split-Path $carpetaInstalador -Parent
$origenProyecto    = Join-Path $raiz "portalwifi"
$origenInstalacion = Join-Path $raiz "Instalacion"

# Fuera del repositorio, a proposito. Ver el comentario de arriba.
$nombrePaquete  = if ($Vacio) { "PORTALWIFI-paquete-vacio" } else { "PORTALWIFI-paquete-con-datos" }
$carpetaPaquete = Join-Path (Split-Path $raiz -Parent) $nombrePaquete
$salida         = Join-Path $carpetaPaquete "PORTALWIFI"

# Archivo suelto que marca la carpeta como generada por este script. Solo se
# borra automaticamente lo que tenga esta marca; cualquier otra cosa se
# respeta y el script se detiene.
$marca = if ($Vacio) { ".paquete-portalwifi-vacio" } else { ".paquete-portalwifi-con-datos" }

$excluirCarpetas = @("node_modules", "dist", ".git", "Logs", "graphify-out")
$excluirArchivos = @(".env", ".env.respaldo-*", "*.tsbuildinfo", "vite.config.js", "vite.config.d.ts")

# Cuenta las filas de cada tabla LEYENDO EL ARCHIVO de la copia, no
# consultando la base.
#
# Parece un rodeo, pero es la unica forma de que el numero corresponda a lo
# que hay adentro del archivo. Consultar la base da el numero de ESE
# instante, y el sistema sigue funcionando mientras se arma el paquete: un
# cliente que se registra entre el volcado y el conteo deja el manifiesto
# diciendo 786 donde el archivo trae 785, y el instalador, alla en el
# servidor, reporta una restauracion fallida que en realidad salio perfecta.
#
# pg_dump escribe los datos en bloques COPY: una linea de encabezado, las
# filas, y una linea con "\." sola que cierra. Se cuentan esas.
function ContarFilasDelVolcado($ruta) {
    $conteos = [ordered]@{}
    $lector = New-Object System.IO.StreamReader($ruta, [System.Text.Encoding]::UTF8)
    try {
        $tabla = $null
        $n = 0
        while ($null -ne ($linea = $lector.ReadLine())) {
            if ($null -eq $tabla) {
                if ($linea -match '^COPY public\.([A-Za-z0-9_]+) .*FROM stdin;$') {
                    $tabla = $Matches[1]
                    $n = 0
                }
            }
            elseif ($linea -eq '\.') {
                $conteos[$tabla] = $n
                $tabla = $null
            }
            else { $n++ }
        }
        # Un bloque COPY abierto y nunca cerrado significa archivo cortado.
        if ($null -ne $tabla) { throw "La copia esta cortada: el bloque de datos de '$tabla' no termina." }
    }
    finally { $lector.Dispose() }
    return $conteos
}

function Escribir($texto, $color = "Gray") { Write-Host "  $texto" -ForegroundColor $color }
function Titulo($texto) {
    Write-Host ""
    Write-Host "========================================================"
    Write-Host "  $texto"
    Write-Host "========================================================"
    Write-Host ""
}

function EsSubcarpetaDe($posibleHija, $posiblePadre) {
    # En Windows los nombres de carpeta no distinguen mayusculas, asi que
    # "PORTALWIFI" y "portalwifi" son la misma carpeta. Esa confusion ya borro el
    # proyecto una vez; esta comparacion es la red de seguridad.
    $a = [System.IO.Path]::GetFullPath($posibleHija).TrimEnd('\') + '\'
    $b = [System.IO.Path]::GetFullPath($posiblePadre).TrimEnd('\') + '\'
    return $a.StartsWith($b, [System.StringComparison]::OrdinalIgnoreCase)
}

function Pausa {
    Write-Host ""
    Write-Host "  Presione cualquier tecla para cerrar..." -ForegroundColor Cyan
    try { [System.Console]::ReadKey($true) | Out-Null }
    catch { try { [System.Console]::In.ReadLine() | Out-Null } catch {} }
}

# Lee una clave del .env sin traerse el archivo entero a memoria ni exponer
# las contrasenas en pantalla.
function LeerDelEnv($ruta, $clave) {
    if (-not (Test-Path $ruta)) { return "" }
    foreach ($linea in [System.IO.File]::ReadAllLines($ruta)) {
        $t = $linea.Trim()
        if ($t.StartsWith("#")) { continue }
        $i = $t.IndexOf("=")
        if ($i -lt 1) { continue }
        if ($t.Substring(0, $i).Trim() -eq $clave) { return $t.Substring($i + 1).Trim() }
    }
    return ""
}

# Escribe un archivo de texto tal como lo espera Linux: saltos de linea \n y
# sin BOM.
#
# Set-Content -Encoding utf8 en PowerShell 5.1 hace las dos cosas mal: mete
# BOM y termina las lineas con CR+LF. En el manifiesto eso no se nota al
# mirarlo, pero el instalador lee "785\r" donde espera "785" y ninguna
# comprobacion coincide: reporta la restauracion como fallida estando bien.
function EscribirTextoParaLinux($ruta, $lineas) {
    $sinBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($ruta, (($lineas -join "`n") + "`n"), $sinBom)
}

if ($Vacio) { Titulo "PORTALWIFI  -  Paquete de instalacion VACIO (cliente nuevo)" }
else        { Titulo "PORTALWIFI  -  Paquete de instalacion CON DATOS" }

try {
    # -----------------------------------------------------------------
    # Comprobaciones previas
    # -----------------------------------------------------------------
    if (-not (Test-Path $origenProyecto))    { throw "No encontre la carpeta 'portalwifi' en $raiz" }
    if (-not (Test-Path $origenInstalacion)) { throw "No encontre la carpeta 'Instalacion' en $raiz (de ahi salen el desinstalador y la configuracion del MikroTik)" }

    if ((EsSubcarpetaDe $salida $raiz) -or (EsSubcarpetaDe $raiz $salida)) {
        throw "El destino ($salida) esta dentro del proyecto ($raiz). Armar el paquete ahi borraria el proyecto."
    }

    if (-not $Vacio) {
    Escribir "Comprobando Docker..." "DarkGray"
    docker version --format "{{.Server.Version}}" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Docker no responde. Abri Docker Desktop y espera a que arranque." }

    # El contenedor se resuelve por compose y no por nombre fijo: si alguien
    # renombra el proyecto, el nombre "portalwifi-postgres-1" deja de existir.
    Push-Location $origenProyecto
    $idPostgres = (docker compose ps -q postgres | Out-String).Trim()
    Pop-Location
    if ([string]::IsNullOrWhiteSpace($idPostgres)) {
        throw "El contenedor de la base de datos no esta corriendo.`n  Levanta el sistema primero (Iniciar PORTALWIFI) y volve a intentar.`n  Sin la base andando no hay datos que copiar."
    }
    $idPostgres = $idPostgres.Split("`n")[0].Trim()

    $envRuta  = Join-Path $origenProyecto ".env"
    $pgUsuario = LeerDelEnv $envRuta "POSTGRES_USER"
    $pgBase    = LeerDelEnv $envRuta "POSTGRES_DB"
    if ([string]::IsNullOrWhiteSpace($pgUsuario)) { $pgUsuario = "wifi_portal" }
    if ([string]::IsNullOrWhiteSpace($pgBase))    { $pgBase    = "wifi_portal" }
    }

    $version = "desconocida"
    $pkgBackend = Join-Path $origenProyecto "backend\package.json"
    if (Test-Path $pkgBackend) {
        $version = (Get-Content $pkgBackend -Raw | ConvertFrom-Json).version
    }

    Escribir "Version del sistema: $version" "DarkGray"
    if (-not $Vacio) { Escribir "Base de datos: $pgBase (usuario $pgUsuario)" "DarkGray" }

    # -----------------------------------------------------------------
    # Preparar la carpeta de salida
    # -----------------------------------------------------------------
    if (Test-Path $salida) {
        if (-not (Test-Path (Join-Path $salida $marca))) {
            throw "Ya existe $salida y no la creo este script. Revisala y borrala a mano si no la necesitas."
        }
        Escribir "Borrando el paquete anterior..." "DarkGray"
        Remove-Item $salida -Recurse -Force
    }
    New-Item -ItemType Directory -Path $salida -Force | Out-Null
    Set-Content -Path (Join-Path $salida $marca) -Value "Generado por Crear-paquete.ps1 ($(if ($Vacio) { 'vacio' } else { 'con datos' }))" -Encoding utf8

    if (-not $Vacio) {
    $destinoDatos = Join-Path $salida "datos"
    New-Item -ItemType Directory -Path $destinoDatos -Force | Out-Null

    # -----------------------------------------------------------------
    # 1. Copia de la base de datos
    # -----------------------------------------------------------------
    # pg_dump escribe DENTRO del contenedor y despues se copia con docker cp.
    # Redirigir su salida a un archivo de Windows la pasaria por la consola de
    # PowerShell, que reescribe los finales de linea y la codificacion: el
    # archivo llegaria corrupto al servidor y el error recien aparece al
    # restaurar, cuando ya no hay vuelta atras.
    #
    # --no-owner y --no-acl: el servidor va a tener su propio usuario de base
    # de datos con otra contrasena. Sin esto, la restauracion fallaria en cada
    # "ALTER TABLE ... OWNER TO wifi_portal" si el usuario alla se llama
    # distinto.
    #
    # Tampoco lleva --clean: borrar tablas es decision del instalador, que
    # pregunta antes. Un dump que borra solo es un dump peligroso.
    Write-Host ""
    Escribir "Copiando la base de datos..." "White"
    $tmpEnContenedor = "/tmp/portalwifi-datos.sql"
    docker exec $idPostgres pg_dump -U $pgUsuario -d $pgBase --no-owner --no-acl --file=$tmpEnContenedor
    if ($LASTEXITCODE -ne 0) { throw "pg_dump fallo. La base de datos no se pudo copiar." }

    $dumpLocal = Join-Path $destinoDatos "base-de-datos.sql"
    docker cp "${idPostgres}:$tmpEnContenedor" $dumpLocal
    if ($LASTEXITCODE -ne 0) { throw "No se pudo traer la copia desde el contenedor." }
    docker exec $idPostgres rm -f $tmpEnContenedor | Out-Null

    # Comprobacion 1: pg_dump escribe esta linea al final, y solo si termino.
    # Un dump cortado por la mitad (disco lleno, contenedor reiniciado) se ve
    # igual de valido si uno solo mira que el archivo exista.
    $ultimas = Get-Content $dumpLocal -Tail 5 -ErrorAction SilentlyContinue
    if (-not ($ultimas -match "PostgreSQL database dump complete")) {
        throw "La copia de la base quedo incompleta (le falta la marca final de pg_dump)."
    }

    $tamanoMB = [math]::Round((Get-Item $dumpLocal).Length / 1MB, 2)
    Escribir "base-de-datos.sql  ($tamanoMB MB)" "Green"

    # -----------------------------------------------------------------
    # 2. Conteo de filas, para verificar la restauracion en el servidor
    # -----------------------------------------------------------------
    Escribir "Contando registros..." "DarkGray"
    $conteos = ContarFilasDelVolcado $dumpLocal
    foreach ($t in $conteos.Keys) {
        Escribir ("{0,-24} {1,8}" -f $t, $conteos[$t]) "DarkGray"
    }

    # -----------------------------------------------------------------
    # 3. Archivos de publicidad
    # -----------------------------------------------------------------
    # Viven en un volumen de Docker, no en una carpeta del disco, asi que hay
    # que sacarlos con un contenedor de paso. Van junto con la base a
    # proposito: la tabla "promo" guarda el NOMBRE del archivo, no el archivo.
    # Restaurar una sin la otra deja la publicidad apuntando a la nada.
    Write-Host ""
    Escribir "Copiando los archivos de publicidad..." "White"
    $volumenPromo = ""
    Push-Location $origenProyecto
    $idBackend = (docker compose ps -q backend | Out-String).Trim().Split("`n")[0].Trim()
    Pop-Location
    if (-not [string]::IsNullOrWhiteSpace($idBackend)) {
        $volumenPromo = (docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/uploads"}}{{.Name}}{{end}}{{end}}' $idBackend | Out-String).Trim()
    }
    if ([string]::IsNullOrWhiteSpace($volumenPromo)) { $volumenPromo = "portalwifi_promo_uploads" }

    $destinoDatosDocker = $destinoDatos -replace '\\', '/'
    docker run --rm -v "${volumenPromo}:/origen:ro" -v "${destinoDatosDocker}:/destino" alpine:3.20 `
        tar -cf /destino/publicidad.tar -C /origen .
    if ($LASTEXITCODE -ne 0) { throw "No se pudieron copiar los archivos de publicidad." }

    $tarRuta = Join-Path $destinoDatos "publicidad.tar"
    $promoKB = [math]::Round((Get-Item $tarRuta).Length / 1KB, 0)
    Escribir "publicidad.tar  ($promoKB KB)" "Green"

    # -----------------------------------------------------------------
    # 4. Manifiesto
    # -----------------------------------------------------------------
    $lineasManifiesto = @(
        "# Manifiesto del paquete PORTALWIFI con datos",
        "# Lo lee el instalador para comprobar que la restauracion quedo completa.",
        "# No editar a mano.",
        "",
        "version=$version",
        "generado=$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
        "origen=$env:COMPUTERNAME",
        "postgres_db=$pgBase",
        "postgres_user=$pgUsuario",
        "volumen_publicidad=$volumenPromo",
        ""
    )
    foreach ($t in $conteos.Keys) { $lineasManifiesto += "filas.$($t)=$($conteos[$t])" }
    EscribirTextoParaLinux (Join-Path $destinoDatos "MANIFIESTO.txt") $lineasManifiesto
    }

    # -----------------------------------------------------------------
    # 5. El sistema
    # -----------------------------------------------------------------
    Write-Host ""
    Escribir "Copiando el sistema (sin librerias ni datos locales)..." "White"
    $destinoSistema = Join-Path $salida "sistema"

    $argumentos = @(
        $origenProyecto, $destinoSistema, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
        "/XD"
    ) + $excluirCarpetas + @("/XF") + $excluirArchivos

    $null = robocopy @argumentos
    # robocopy devuelve 0-7 en casos normales; 8 o mas es error real.
    if ($LASTEXITCODE -ge 8) { throw "Fallo la copia del sistema (robocopy devolvio $LASTEXITCODE)" }

    # El certificado es de ESTA PC: no sirve en el servidor y encima lo
    # confundiria, porque el instalador saltea la generacion si encuentra uno.
    $ssl = Join-Path $destinoSistema "nginx\ssl"
    if (Test-Path $ssl) {
        Get-ChildItem $ssl -File | Where-Object { $_.Name -ne ".gitkeep" } | Remove-Item -Force
    }

    $logs = Join-Path $destinoSistema "Logs"
    if (-not (Test-Path $logs)) { New-Item -ItemType Directory -Path $logs | Out-Null }

    # -----------------------------------------------------------------
    # 6. Scripts del instalador
    # -----------------------------------------------------------------
    Escribir "Copiando el instalador y el manual..." "White"
    Get-ChildItem $carpetaInstalador -File |
        Where-Object { $_.Name -notlike "Crear-paquete*.ps1" } |
        ForEach-Object { Copy-Item $_.FullName -Destination $salida }

    # El desinstalador y la configuracion del router salen de "Instalacion/":
    # una sola copia de cada uno, para que no se separen en dos versiones que
    # despues nadie sabe cual es la buena.
    foreach ($archivo in @("desinstalar.sh", "DESINSTALAR-PORTALWIFI.desktop", "mikrotik-hex-s.rsc")) {
        $origen = Join-Path $origenInstalacion $archivo
        if (-not (Test-Path $origen)) { throw "Falta $archivo en $origenInstalacion" }
        Copy-Item $origen -Destination $salida
    }

    # -----------------------------------------------------------------
    # 7. Finales de linea
    # -----------------------------------------------------------------
    # Windows termina las lineas con CR+LF. Un .sh con CR+LF no arranca en
    # Linux y el error no dice nada util: el shebang queda como "#!/bin/sh\r",
    # el kernel busca un interprete llamado "/bin/sh\r" y responde
    #     exec ./instalar.sh: no such file or directory
    # senalando un archivo que si existe.
    #
    # El .sql tambien: no rompe nada, pero infla el archivo y ensucia el
    # diagnostico si hay que mirarlo a mano.
    Escribir "Normalizando finales de linea..." "DarkGray"
    $aNormalizar = Get-ChildItem $salida -Recurse -File -Include "*.sh", "*.desktop", "Dockerfile", "*.conf", "*.rsc", "*.sql", "*.txt", "*.md" -ErrorAction SilentlyContinue
    $convertidos = 0
    foreach ($archivo in $aNormalizar) {
        $texto = [System.IO.File]::ReadAllText($archivo.FullName)
        if ($texto.Contains("`r`n")) {
            # Sin BOM: un BOM antes del "#!" tiene el mismo efecto que el CR.
            $sinBom = New-Object System.Text.UTF8Encoding $false
            [System.IO.File]::WriteAllText($archivo.FullName, $texto.Replace("`r`n", "`n"), $sinBom)
            $convertidos++
        }
    }
    Escribir "$convertidos archivo(s) normalizado(s)" "DarkGray"

    # -----------------------------------------------------------------
    # Resumen
    # -----------------------------------------------------------------
    $totalMB = [math]::Round(((Get-ChildItem $salida -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)

    Titulo "PAQUETE LISTO"
    Write-Host "  Carpeta:  $salida"
    Write-Host "  Tamano:   $totalMB MB"
    Write-Host "  Version:  $version"
    Write-Host ""
    Write-Host "  Contenido:" -ForegroundColor Cyan
    Write-Host "    instalar.sh          el instalador (openSUSE Leap o SLES)"
    Write-Host "    desinstalar.sh       para limpiar o desinstalar"
    Write-Host "    MANUAL.md            el manual completo"
    Write-Host "    mikrotik-hex-s.rsc   configuracion del router"
    Write-Host "    sistema/             el sistema (backend, panel, portal)"
    if ($Vacio) {
        Write-Host ""
        Write-Host "  SIN DATOS: instalacion de cero para una empresa nueva." -ForegroundColor Green
        Write-Host "  El instalador pide el usuario y la contrasena del panel." -ForegroundColor Green
    }
    else {
        Write-Host "    datos/               la base de datos y la publicidad"
        Write-Host ""
        Write-Host "  CONTIENE DATOS DE CLIENTES REALES" -ForegroundColor Yellow
        Write-Host "  Cedulas y telefonos. No lo subas a ningun lado, no lo mandes" -ForegroundColor Yellow
        Write-Host "  por correo, y borra el pendrive cuando el servidor este listo." -ForegroundColor Yellow
    }
    Write-Host ""
    Write-Host "  Siguiente paso: copiar la carpeta PORTALWIFI al pendrive y" -ForegroundColor Cyan
    Write-Host "  seguir el MANUAL desde el servidor." -ForegroundColor Cyan
    Write-Host ""
    Pausa
}
catch {
    Write-Host ""
    Write-Host "========================================================" -ForegroundColor Red
    Write-Host "  NO SE PUDO ARMAR EL PAQUETE" -ForegroundColor Red
    Write-Host "========================================================" -ForegroundColor Red
    Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ""
    Pausa
    exit 1
}
