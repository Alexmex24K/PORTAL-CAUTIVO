# =====================================================================
# Panel PORTALWIFI (servidor) - para las PC de la oficina
# =====================================================================
# Abre el panel de administracion de PORTALWIFI que corre en el servidor
# Linux, desde cualquier PC de la red de la oficina.
#
# Hace tres cosas:
#   1. Comprueba que el servidor responda. Si no, lo dice claro en vez de
#      abrir una pestana con error de conexion.
#   2. La primera vez, instala el certificado del servidor como de
#      confianza (solo para el usuario de esta PC, sin permisos de
#      administrador). Sin eso el navegador muestra "La conexion no es
#      privada" y el indicador en vivo del panel no conecta.
#   3. Abre el panel como si fuera un programa (ventana sin barra de
#      direcciones) con Chrome o Edge; si no hay ninguno, con el navegador
#      predeterminado.
#
# SEGURIDAD DEL CERTIFICADO
# El certificado se toma del propio servidor al conectarse, pero SOLO se
# instala si su huella es la que viene grabada aca abajo. Sin esa
# comprobacion, cualquier equipo de la red que se hiciera pasar por el
# servidor podria lograr que esta PC confiara en el. Si alguna vez se
# regenera el certificado del servidor (por ejemplo al reinstalarlo), hay
# que actualizar la huella y volver a compilar este programa.
#
# Se compila a .exe con ps2exe (ver compilar.ps1 en esta misma carpeta).

# Sin valores de fabrica: cada instalacion pone los suyos en servidor.txt
# (ver abajo) o aca mismo antes de compilar.
$servidor = ""
$huellaEsperada = ""

# Se puede apuntar a otro servidor sin recompilar: un archivo servidor.txt
# junto al .exe con la IP en la primera linea (y opcionalmente la huella en
# la segunda). OJO: $PSScriptRoot viene vacio cuando esto corre compilado,
# asi que la carpeta se saca del propio ejecutable.
$carpeta = Split-Path -Parent ([System.Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)
$archivoServidor = Join-Path $carpeta "servidor.txt"
if (Test-Path $archivoServidor) {
    $lineas = @(Get-Content $archivoServidor | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith("#") })
    if ($lineas.Count -ge 1) { $servidor = $lineas[0] }
    if ($lineas.Count -ge 2) { $huellaEsperada = $lineas[1].ToUpper() -replace "[^0-9A-F]", "" }
}

if (-not $servidor -or -not $huellaEsperada) {
    Write-Host ""
    Write-Host " Falta configurar el servidor." -ForegroundColor Yellow
    Write-Host " Crear junto a este programa un archivo servidor.txt con:"
    Write-Host "   linea 1: la IP del servidor"
    Write-Host "   linea 2: la huella del certificado. En el servidor:"
    Write-Host "     openssl x509 -in /opt/PORTALWIFI/sistema/nginx/ssl/fullchain.pem -noout -fingerprint -sha1"
    Write-Host ""
    try { Read-Host "Presiona Enter para cerrar" | Out-Null } catch {}
    exit 1
}

$url = "https://$servidor/"

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Pausa([string]$texto = "Presiona Enter para cerrar") {
    Write-Host ""
    try { Read-Host $texto | Out-Null } catch { Start-Sleep -Seconds 8 }
}

function Abrir-PanelComoApp([string]$destino) {
    $candidatos = @(
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
    )
    $navegador = $candidatos | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($navegador) {
        Start-Process -FilePath $navegador -ArgumentList "--app=$destino"
    } else {
        Start-Process $destino
    }
}

# Trae el certificado que presenta el servidor, sin validarlo todavia: justo
# lo que se quiere es poder instalarlo la primera vez.
#
# Se hace en C# y forzando TLS 1.2, a proposito. Compilado como .exe, el
# programa corre sobre .NET Framework SIN la configuracion de PowerShell, y
# ahi la conexion segura se intenta por defecto con TLS 1.0, que el servidor
# rechaza: el programa decia "no se pudo conectar" con el servidor andando.
# Desde PowerShell no pasaba, por eso las pruebas no lo mostraban.
Add-Type -TypeDefinition @"
using System;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;

public static class CertificadoServidor {
    public static string UltimoError = "";

    public static X509Certificate2 Obtener(string equipo, int puerto, int milisegundos) {
        UltimoError = "";
        try {
            using (TcpClient tcp = new TcpClient()) {
                IAsyncResult intento = tcp.BeginConnect(equipo, puerto, null, null);
                if (!intento.AsyncWaitHandle.WaitOne(milisegundos)) {
                    UltimoError = "el servidor no contesto en " + (milisegundos / 1000) + " segundos";
                    return null;
                }
                tcp.EndConnect(intento);
                using (SslStream ssl = new SslStream(tcp.GetStream(), false,
                        delegate { return true; })) {
                    ssl.AuthenticateAsClient(equipo, null, SslProtocols.Tls12, false);
                    return new X509Certificate2(ssl.RemoteCertificate);
                }
            }
        } catch (Exception e) {
            UltimoError = e.GetBaseException().Message;
            return null;
        }
    }
}
"@

function Obtener-CertificadoDelServidor([string]$equipo) {
    return [CertificadoServidor]::Obtener($equipo, 443, 5000)
}

Write-Host "===================================================="
Write-Host " Panel PORTALWIFI - servidor $servidor"
Write-Host "===================================================="
Write-Host ""

# --- 1. El servidor responde? ---
Write-Host "Conectando con el servidor..."
$certificado = Obtener-CertificadoDelServidor $servidor
if (-not $certificado) {
    Write-Host ""
    Write-Host " No se pudo conectar con el servidor $servidor." -ForegroundColor Yellow
    Write-Host "   Motivo: $([CertificadoServidor]::UltimoError)" -ForegroundColor DarkGray
    Write-Host ""
    Write-Host " Puede ser que:"
    Write-Host "   - esta PC no este en la red de la oficina (o no tenga cable/WiFi),"
    Write-Host "   - el servidor este apagado o reiniciandose (espera 2 minutos),"
    Write-Host "   - PORTALWIFI este detenido en el servidor."
    Write-Host ""
    Write-Host " Si sigue asi, avisale a Sistemas."
    Pausa
    exit 1
}

# --- 2. Certificado de confianza ---
if ($certificado.Thumbprint -ne $huellaEsperada) {
    Write-Host ""
    Write-Host " ATENCION: el certificado que presenta el servidor NO es el esperado." -ForegroundColor Red
    Write-Host "   esperado: $huellaEsperada" -ForegroundColor Red
    Write-Host "   recibido: $($certificado.Thumbprint)" -ForegroundColor Red
    Write-Host ""
    Write-Host " Por seguridad NO se instala. Puede ser que el servidor se haya"
    Write-Host " reinstalado (y haya que actualizar este programa), o que otro equipo"
    Write-Host " de la red se este haciendo pasar por el. Avisale a Sistemas."
    Write-Host ""
    $abrir = Read-Host "Abrir el panel igual, con la advertencia del navegador? (S/N)"
    if ($abrir -eq "S" -or $abrir -eq "s") { Abrir-PanelComoApp $url }
    exit 1
}

$yaConfiable = Get-ChildItem Cert:\CurrentUser\Root -ErrorAction SilentlyContinue |
    Where-Object { $_.Thumbprint -eq $huellaEsperada }

if (-not $yaConfiable) {
    Write-Host ""
    Write-Host "Es la primera vez que esta PC abre el panel." -ForegroundColor Cyan
    Write-Host "Se va a instalar el certificado del servidor para que el navegador"
    Write-Host "no muestre advertencias. Es solo para tu usuario."
    Write-Host ""
    Write-Host "Windows va a mostrar un aviso de seguridad: responde SI." -ForegroundColor Yellow
    Write-Host ""
    try {
        $almacen = New-Object System.Security.Cryptography.X509Certificates.X509Store("Root", "CurrentUser")
        $almacen.Open("ReadWrite")
        $almacen.Add($certificado)
        $almacen.Close()
    } catch {}

    # Se comprueba que haya quedado: si se responde NO al aviso de Windows, no
    # da error, simplemente no lo agrega.
    $quedo = Get-ChildItem Cert:\CurrentUser\Root -ErrorAction SilentlyContinue |
        Where-Object { $_.Thumbprint -eq $huellaEsperada }
    if ($quedo) {
        Write-Host "Certificado instalado." -ForegroundColor Green
        Write-Host "Si el navegador ya estaba abierto, cerralo del todo para que lo tome."
    } else {
        Write-Host "No se instalo el certificado (se respondio NO al aviso)." -ForegroundColor Yellow
        Write-Host "El panel se abre igual, pero el navegador va a mostrar una advertencia."
    }
    Write-Host ""
}

# --- 3. El sistema esta sano? ---
$respuesta = & curl.exe -sk --max-time 8 "https://$servidor/api/health" 2>$null
if ($respuesta -notmatch '"status"\s*:\s*"ok"') {
    Write-Host ""
    Write-Host " El servidor responde, pero PORTALWIFI no esta del todo bien." -ForegroundColor Yellow
    if ($respuesta) { Write-Host "   Respuesta: $respuesta" }
    Write-Host " Se abre el panel igual; si algo no anda, avisale a Sistemas."
    Write-Host ""
    Start-Sleep -Seconds 3
}

Write-Host "Abriendo el panel..." -ForegroundColor Green
Abrir-PanelComoApp $url
Start-Sleep -Seconds 1
exit 0
