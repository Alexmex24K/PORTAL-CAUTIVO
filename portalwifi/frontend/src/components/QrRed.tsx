import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Tarjeta } from "./informe";

// QR PARA CONECTARSE AL WIFI (1.30.0)
//
// El teléfono lo lee con la cámara y ofrece "Conectarse a <red>"; al entrar,
// sale el portal como siempre. Se arma con el nombre GUARDADO en UniFi (no con
// lo que se esté escribiendo sin guardar): si se cambia el nombre de la red,
// este QR cambia solo, pero el que esté impreso hay que volver a imprimirlo.
//
// Formato estándar de WiFi en QR: WIFI:T:nopass;S:<nombre>;H:true;;
// La red de invitados es abierta (el registro lo hace el portal), por eso
// nopass. En el nombre, \ ; , : y " van escapados con \.

function textoWifi(ssid: string, oculta: boolean): string {
    const nombre = ssid.replace(/([\\;,:"])/g, "\\$1");
    return `WIFI:T:nopass;S:${nombre};${oculta ? "H:true;" : ""};`;
}

const escaparHtml = (t: string): string =>
    t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Hoja para pegar en la tienda: logo, el QR grande, el nombre de la red y qué
// hacer después. Se escribe en una ventana aparte y se manda a imprimir.
function hojaParaImprimir(ssid: string, qr: string, logo: string | null): string {
    const red = escaparHtml(ssid);
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>WiFi ${red}</title>
<style>
  @page { size: A4 portrait; margin: 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, "Segoe UI", Arial, sans-serif; color: #111; text-align: center; }
  .hoja { display: flex; flex-direction: column; align-items: center; gap: 18px; padding-top: 10mm; }
  /* Alto fijo: un logo SVG sin tamaño propio (el genérico) se achica a nada. */
  img.logo { height: 28mm; width: auto; max-width: 80mm; object-fit: contain; }
  h1 { font-size: 34pt; margin: 0; }
  .sub { font-size: 16pt; margin: 0; color: #333; }
  img.qr { width: 120mm; height: 120mm; image-rendering: pixelated; }
  .red { font-size: 22pt; font-weight: 700; margin: 0; }
  ol { text-align: left; font-size: 14pt; line-height: 1.6; margin: 6px 0 0; }
</style></head><body><div class="hoja">
  ${logo ? `<img class="logo" src="${logo}" alt="">` : ""}
  <h1>WiFi gratis</h1>
  <p class="sub">Escanea con la cámara de tu teléfono</p>
  <img class="qr" src="${qr}" alt="QR del WiFi">
  <p class="red">Red: ${red}</p>
  <ol>
    <li>Apunta la cámara al código y toca «Conectarse».</li>
    <li>Se abre la página de registro: escribe tu cédula y tu teléfono.</li>
    <li>Toca «Conectarme» y listo.</li>
  </ol>
</div>
<script>
  window.onload = function () { setTimeout(function () { window.print(); }, 300); };
</script>
</body></html>`;
}

export function QrRed({ ssid, oculta }: { ssid: string | null; oculta: boolean }) {
    const [qr, setQr] = useState<string | null>(null);
    const [aviso, setAviso] = useState<string | null>(null);
    // El logo va DENTRO de la hoja (como data URL): la ventana que se escribe
    // con document.write no llegaba a pedir /logo.svg y salía sin logo.
    const [logo, setLogo] = useState<string | null>(null);

    useEffect(() => {
        let vigente = true;
        fetch("/logo.svg")
            .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("sin logo"))))
            .then(
                (blob) =>
                    new Promise<string>((ok, mal) => {
                        const lector = new FileReader();
                        lector.onload = () => ok(String(lector.result));
                        lector.onerror = () => mal(lector.error);
                        lector.readAsDataURL(blob);
                    })
            )
            .then((url) => vigente && setLogo(url))
            .catch(() => undefined);
        return () => {
            vigente = false;
        };
    }, []);

    useEffect(() => {
        let vigente = true;
        setQr(null);
        if (!ssid) return;
        // Corrección de errores M: aguanta un poco de suciedad o brillo en el
        // papel sin hacer el código demasiado denso.
        QRCode.toDataURL(textoWifi(ssid, oculta), { errorCorrectionLevel: "M", margin: 2, width: 1024 })
            .then((url) => vigente && setQr(url))
            .catch(() => vigente && setAviso("No se pudo generar el QR."));
        return () => {
            vigente = false;
        };
    }, [ssid, oculta]);

    function imprimir(): void {
        if (!qr || !ssid) return;
        setAviso(null);
        const ventana = window.open("", "_blank");
        if (!ventana) {
            setAviso("El navegador no dejó abrir la ventana para imprimir. Usá «Descargar imagen».");
            return;
        }
        ventana.document.write(hojaParaImprimir(ssid, qr, logo));
        ventana.document.close();
    }

    function descargar(): void {
        if (!qr || !ssid) return;
        const a = document.createElement("a");
        a.href = qr;
        a.download = `QR WiFi ${ssid.replace(/[\\/:*?"<>|]/g, "")}.png`;
        a.click();
    }

    return (
        <Tarjeta
            titulo="QR para conectarse"
            bajada="Los clientes lo escanean con la cámara y el teléfono se conecta solo a la red; después sale el portal de siempre."
        >
            {ssid === null ? (
                <p className="est-nota">No se pudo leer el nombre de la red desde UniFi: sin nombre no se puede armar el QR.</p>
            ) : (
                <div className="conf-qr">
                    <div className="conf-qr-imagen">
                        {qr ? <img src={qr} alt={`QR para conectarse a ${ssid}`} /> : <span>Generando…</span>}
                    </div>
                    <div className="conf-qr-lado">
                        <p className="conf-qr-red">
                            Red: <strong>{ssid}</strong>
                            {oculta && " (oculta)"}
                        </p>
                        <p className="est-nota">
                            Usa el nombre guardado. Si cambiás el nombre de la red, este QR se actualiza solo, pero
                            el que esté impreso deja de servir: hay que imprimirlo de nuevo.
                        </p>
                        <div className="conf-qr-botones">
                            <button className="portal-btn" type="button" onClick={imprimir} disabled={!qr}>
                                Imprimir
                            </button>
                            <button className="btn-secondary" type="button" onClick={descargar} disabled={!qr}>
                                Descargar imagen
                            </button>
                        </div>
                        {aviso && <p className="error-text">{aviso}</p>}
                    </div>
                </div>
            )}
        </Tarjeta>
    );
}
