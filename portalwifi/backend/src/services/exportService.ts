import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import type { WifiSessionRecord } from "../types";
import type { EntradaLog } from "./logsService";
import type { ResumenCliente } from "./clientSessionService";

const STATUS_LABELS: Record<string, string> = {
    active: "Activa",
    expired: "Expirada",
    kicked: "Expulsado",
};

function formatearFecha(valor: string | null): string {
    if (!valor) return "—";
    return new Date(valor).toLocaleString("es-VE");
}

export async function generarExcelSesiones(sesiones: WifiSessionRecord[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const hoja = workbook.addWorksheet("Clientes WiFi");

    hoja.columns = [
        { header: "Cédula", key: "cedula", width: 15 },
        { header: "Nombre", key: "nombre", width: 28 },
        { header: "Teléfono", key: "telefono", width: 15 },
        { header: "MAC", key: "mac", width: 20 },
        { header: "IP", key: "ip", width: 16 },
        { header: "Estado", key: "estado", width: 12 },
        { header: "Conectado", key: "conectado", width: 22 },
        { header: "Expira/Finalizó", key: "fin", width: 22 },
    ];
    hoja.getRow(1).font = { bold: true };

    for (const s of sesiones) {
        hoja.addRow({
            cedula: s.cedula ?? "",
            nombre: s.nombre_completo ?? "",
            telefono: s.telefono ?? "",
            mac: s.mac_address,
            ip: s.ip_address ?? "",
            estado: STATUS_LABELS[s.status] ?? s.status,
            conectado: formatearFecha(s.started_at),
            fin: formatearFecha(s.ended_at ?? s.expires_at),
        });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

// Bloc de notas: un bloque de texto legible por persona, un cliente debajo
// del otro. Pensado para abrirse con Notepad/TextEdit, no para procesarlo por
// máquina (para eso ya está el Excel).
export function generarTxtSesiones(sesiones: WifiSessionRecord[]): string {
    const lineas: string[] = [];
    lineas.push("Clientes registrados en el WiFi");
    lineas.push(`Generado: ${new Date().toLocaleString("es-VE")}`);
    lineas.push(`Total: ${sesiones.length}`);
    lineas.push("=".repeat(60));
    lineas.push("");

    for (const s of sesiones) {
        lineas.push(`Cédula: ${s.cedula ?? "—"}`);
        lineas.push(`Nombre: ${s.nombre_completo ?? "—"}`);
        lineas.push(`Teléfono: ${s.telefono ?? "—"}`);
        lineas.push(`MAC: ${s.mac_address}`);
        lineas.push(`IP: ${s.ip_address ?? "—"}`);
        lineas.push(`Estado: ${STATUS_LABELS[s.status] ?? s.status}`);
        lineas.push(`Conectado: ${formatearFecha(s.started_at)}`);
        lineas.push(`Expiró/Finalizó: ${formatearFecha(s.ended_at ?? s.expires_at)}`);
        lineas.push("-".repeat(60));
    }

    if (sesiones.length === 0) {
        lineas.push("(sin clientes registrados todavía)");
    }

    return lineas.join("\r\n");
}

export function generarPdfSesiones(sesiones: WifiSessionRecord[]): InstanceType<typeof PDFDocument> {
    const doc = new PDFDocument({ margin: 30, size: "A4", layout: "landscape" });

    doc.fontSize(16).text("Clientes registrados en el WiFi", { align: "center" });
    doc.fontSize(10).fillColor("#666").text(`Generado: ${new Date().toLocaleString("es-VE")}`, { align: "center" });
    doc.moveDown(1);

    const columnas = [
        { titulo: "Cédula", ancho: 90 },
        { titulo: "Nombre", ancho: 160 },
        { titulo: "Teléfono", ancho: 90 },
        { titulo: "MAC", ancho: 120 },
        { titulo: "Estado", ancho: 70 },
        { titulo: "Conectado", ancho: 140 },
    ];

    const inicioX = doc.page.margins.left;
    let y = doc.y;

    function dibujarFila(valores: string[], negrita = false): void {
        let x = inicioX;
        doc.fontSize(9).font(negrita ? "Helvetica-Bold" : "Helvetica").fillColor("#000");
        for (let i = 0; i < columnas.length; i++) {
            doc.text(valores[i] ?? "", x, y, { width: columnas[i].ancho, ellipsis: true });
            x += columnas[i].ancho;
        }
        y += 18;
    }

    dibujarFila(columnas.map((c) => c.titulo), true);
    doc.moveTo(inicioX, y - 4).lineTo(doc.page.width - doc.page.margins.right, y - 4).stroke();

    for (const s of sesiones) {
        if (y > doc.page.height - doc.page.margins.bottom - 20) {
            doc.addPage();
            y = doc.page.margins.top;
        }
        dibujarFila([
            s.cedula ?? "—",
            s.nombre_completo ?? "—",
            s.telefono ?? "—",
            s.mac_address,
            STATUS_LABELS[s.status] ?? s.status,
            formatearFecha(s.started_at),
        ]);
    }

    doc.end();
    return doc;
}

// ---------------------------------------------------------------------------
// Exportación de los logs que el administrador está viendo en ese momento
// (ya filtrados por pestaña y por rango de fecha/hora).
// ---------------------------------------------------------------------------

const ORIGEN_LABELS: Record<string, string> = { admin: "Administración", cliente: "Cliente" };

export async function generarExcelLogs(logs: EntradaLog[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const hoja = workbook.addWorksheet("Logs");

    hoja.columns = [
        { header: "Fecha y hora", key: "fecha", width: 22 },
        { header: "Origen", key: "origen", width: 16 },
        { header: "Acción", key: "accion", width: 34 },
        { header: "Responsable", key: "actor", width: 34 },
        { header: "Detalle", key: "detalle", width: 60 },
        { header: "IP", key: "ip", width: 16 },
    ];
    hoja.getRow(1).font = { bold: true };

    for (const l of logs) {
        hoja.addRow({
            fecha: formatearFecha(l.fecha),
            origen: ORIGEN_LABELS[l.origen] ?? l.origen,
            accion: l.accion,
            actor: l.actor ?? "",
            detalle: l.detalle ?? "",
            ip: l.ip ?? "",
        });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

// Bloc de notas: mismo criterio que generarTxtSesiones — un bloque de texto
// legible por persona, un registro debajo del otro, con el mismo filtro que
// se está viendo en pantalla.
export function generarTxtLogs(logs: EntradaLog[], descripcionFiltro: string): string {
    const lineas: string[] = [];
    lineas.push("Registro de actividad");
    lineas.push(descripcionFiltro);
    lineas.push(`Generado: ${new Date().toLocaleString("es-VE")}`);
    lineas.push(`Total: ${logs.length}`);
    lineas.push("=".repeat(60));
    lineas.push("");

    for (const l of logs) {
        lineas.push(`Fecha: ${formatearFecha(l.fecha)}`);
        lineas.push(`Origen: ${ORIGEN_LABELS[l.origen] ?? l.origen}`);
        lineas.push(`Acción: ${l.accion}`);
        lineas.push(`Responsable: ${l.actor ?? "—"}`);
        lineas.push(`Detalle: ${l.detalle ?? "—"}`);
        lineas.push(`IP: ${l.ip ?? "—"}`);
        lineas.push("-".repeat(60));
    }

    if (logs.length === 0) {
        lineas.push("(sin registros para el filtro seleccionado)");
    }

    return lineas.join("\r\n");
}

export function generarPdfLogs(logs: EntradaLog[], descripcionFiltro: string): InstanceType<typeof PDFDocument> {
    const doc = new PDFDocument({ margin: 30, size: "A4", layout: "landscape" });

    doc.fontSize(16).text("Registro de actividad", { align: "center" });
    doc.fontSize(9).fillColor("#666").text(descripcionFiltro, { align: "center" });
    doc.fontSize(9).fillColor("#666").text(`Generado: ${new Date().toLocaleString("es-VE")}`, { align: "center" });
    doc.moveDown(1);

    const columnas = [
        { titulo: "Fecha y hora", ancho: 115 },
        { titulo: "Origen", ancho: 75 },
        { titulo: "Acción", ancho: 150 },
        { titulo: "Responsable", ancho: 160 },
        { titulo: "Detalle", ancho: 260 },
    ];

    const inicioX = doc.page.margins.left;
    let y = doc.y;

    function dibujarFila(valores: string[], negrita = false): void {
        let x = inicioX;
        doc.fontSize(8).font(negrita ? "Helvetica-Bold" : "Helvetica").fillColor("#000");
        for (let i = 0; i < columnas.length; i++) {
            doc.text(valores[i] ?? "", x, y, { width: columnas[i].ancho, ellipsis: true });
            x += columnas[i].ancho;
        }
        y += 16;
    }

    dibujarFila(columnas.map((c) => c.titulo), true);
    doc.moveTo(inicioX, y - 4).lineTo(doc.page.width - doc.page.margins.right, y - 4).stroke();

    for (const l of logs) {
        if (y > doc.page.height - doc.page.margins.bottom - 20) {
            doc.addPage();
            y = doc.page.margins.top;
        }
        dibujarFila([
            formatearFecha(l.fecha),
            ORIGEN_LABELS[l.origen] ?? l.origen,
            l.accion,
            l.actor ?? "—",
            l.detalle ?? "—",
        ]);
    }

    if (logs.length === 0) {
        dibujarFila(["(sin registros para el filtro seleccionado)"]);
    }

    doc.end();
    return doc;
}

// ---------------------------------------------------------------------------
// Histórico de conexiones: una fila por PERSONA, no por dispositivo
// ---------------------------------------------------------------------------

export async function generarExcelResumenClientes(clientes: ResumenCliente[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const hoja = workbook.addWorksheet("Histórico de conexiones");

    hoja.columns = [
        { header: "Cédula", key: "cedula", width: 15 },
        { header: "Nombre", key: "nombre", width: 32 },
        { header: "Teléfono", key: "telefono", width: 15 },
        { header: "Última conexión", key: "ultima", width: 22 },
        { header: "Veces que navegó", key: "navego", width: 18 },
        { header: "Solo se conectó", key: "conectado", width: 18 },
        { header: "Dispositivos", key: "dispositivos", width: 12 },
    ];
    hoja.getRow(1).font = { bold: true };

    for (const c of clientes) {
        hoja.addRow({
            cedula: c.cedula,
            nombre: c.nombre_completo ?? "",
            telefono: c.telefono ?? "",
            ultima: formatearFecha(c.ultima_conexion),
            navego: c.veces_navego,
            conectado: c.veces_conectado,
            dispositivos: c.macs.length,
        });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export function generarTxtResumenClientes(clientes: ResumenCliente[], descripcionFiltro: string): string {
    const lineas: string[] = [];
    lineas.push("Histórico de conexiones");
    lineas.push(descripcionFiltro);
    lineas.push(`Generado: ${new Date().toLocaleString("es-VE")}`);
    lineas.push(`Total: ${clientes.length} persona(s)`);
    lineas.push("=".repeat(60));
    lineas.push("");

    for (const c of clientes) {
        lineas.push(`${c.nombre_completo ?? "(sin nombre)"} — ${c.cedula}`);
        lineas.push(`  Teléfono: ${c.telefono ?? "—"}`);
        lineas.push(`  Última conexión: ${formatearFecha(c.ultima_conexion)}`);
        lineas.push(`  Veces que navegó: ${c.veces_navego}`);
        lineas.push(`  Solo se conectó: ${c.veces_conectado}`);
        lineas.push(`  Dispositivos: ${c.macs.length}`);
        lineas.push("-".repeat(60));
    }

    return lineas.join("\r\n");
}

export function generarPdfResumenClientes(
    clientes: ResumenCliente[],
    descripcionFiltro: string
): InstanceType<typeof PDFDocument> {
    const doc = new PDFDocument({ margin: 30, size: "A4", layout: "landscape" });

    doc.fontSize(16).text("Histórico de conexiones", { align: "center" });
    doc.fontSize(9).fillColor("#666").text(descripcionFiltro, { align: "center" });
    doc.fontSize(9).fillColor("#666").text(`Generado: ${new Date().toLocaleString("es-VE")}`, { align: "center" });
    doc.moveDown(1);

    const columnas = [
        { titulo: "Cédula", ancho: 95 },
        { titulo: "Nombre", ancho: 235 },
        { titulo: "Teléfono", ancho: 100 },
        { titulo: "Última conexión", ancho: 130 },
        { titulo: "Navegó", ancho: 65 },
        { titulo: "Solo conexión", ancho: 90 },
    ];

    const inicioX = doc.page.margins.left;
    let y = doc.y;

    function dibujarFila(valores: string[], negrita = false): void {
        let x = inicioX;
        doc.fontSize(8).font(negrita ? "Helvetica-Bold" : "Helvetica").fillColor("#000");
        for (let i = 0; i < columnas.length; i++) {
            doc.text(valores[i] ?? "", x, y, { width: columnas[i].ancho, ellipsis: true });
            x += columnas[i].ancho;
        }
        y += 16;
    }

    dibujarFila(columnas.map((c) => c.titulo), true);
    doc.moveTo(inicioX, y - 4).lineTo(doc.page.width - doc.page.margins.right, y - 4).stroke();

    for (const c of clientes) {
        if (y > doc.page.height - doc.page.margins.bottom - 20) {
            doc.addPage();
            y = doc.page.margins.top;
        }
        dibujarFila([
            c.cedula,
            c.nombre_completo ?? "—",
            c.telefono ?? "—",
            formatearFecha(c.ultima_conexion),
            String(c.veces_navego),
            String(c.veces_conectado),
        ]);
    }

    doc.end();
    return doc;
}
