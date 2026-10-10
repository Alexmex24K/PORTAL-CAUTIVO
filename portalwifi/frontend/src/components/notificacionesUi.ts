import type { Notificacion, NivelNotificacion } from "../api/types";

// Cómo se muestra cada aviso, igual en la campanita y en la pantalla
// Notificaciones.
//
// Desde la 1.19.0 el COLOR es el nivel (lo que significa) y no el estado:
//   rojo Grave · naranja Atención · verde Bien · gris Rutina
// Un corte del proveedor ya resuelto sigue rojo en el historial, para que se
// lea como lo que fue. El estado se ve aparte: lo nuevo en negrita con la
// pastilla "Nueva", y la grave abierta con fondo suave y el punto latiendo.

export const NOMBRE_CATEGORIA: Record<Notificacion["categoria"], string> = {
    copias: "Copias de seguridad",
    aps: "Puntos de acceso",
    internet: "Internet",
    publicidad: "Publicidad",
    sistema: "Sistema",
};

export const NOMBRE_NIVEL: Record<NivelNotificacion, string> = {
    grave: "Grave",
    atencion: "Atención",
    bien: "Bien",
    rutina: "Rutina",
};

// Clase del punto: el rojo late sólo mientras la alerta está abierta.
export function luzDe(n: Notificacion): string {
    switch (n.nivel) {
        case "grave":
            return n.estado === "abierta" ? "rojo" : "rojo-quieto";
        case "atencion":
            return "naranja";
        case "bien":
            return "verde";
        default:
            return "gris";
    }
}

export function textoEstado(n: Notificacion): string {
    switch (n.estado) {
        case "abierta":
            return "Alerta abierta";
        case "resuelta":
            return n.resuelta_como === "usuario"
                ? `Solucionada${n.resuelta_por ? ` por ${n.resuelta_por}` : ""}`
                : "Se solucionó sola";
        case "nueva":
            return "Sin ver";
        case "reemplazada":
            return "Reemplazada por una más nueva";
        default:
            return "Vista";
    }
}

export function haceCuanto(iso: string, ahora = Date.now()): string {
    const s = Math.max(0, Math.round((ahora - new Date(iso).getTime()) / 1000));
    if (s < 60) return "recién";
    const m = Math.round(s / 60);
    if (m < 60) return `hace ${m} min`;
    const h = Math.round(m / 60);
    if (h < 24) return `hace ${h} h`;
    const d = Math.round(h / 24);
    return d === 1 ? "ayer" : `hace ${d} días`;
}

export function hora(iso: string): string {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// "Hoy", "Ayer" o "lunes 3 de octubre", para agrupar el historial por día.
export function nombreDelDia(iso: string, ahora = new Date()): string {
    const d = new Date(iso);
    const dia = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diferencia = Math.round((dia(ahora) - dia(d)) / 86_400_000);
    if (diferencia === 0) return "Hoy";
    if (diferencia === 1) return "Ayer";
    const texto = d.toLocaleDateString("es-VE", { weekday: "long", day: "numeric", month: "long" });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
}
