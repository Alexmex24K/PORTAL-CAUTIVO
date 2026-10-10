// Texto de la columna "Tiempo de sesión", compartido entre "Dispositivos
// conectados" y "Clientes exclusivos" para que ambas digan lo mismo.
//
// Se muestra en minutos, y pasa a segundos cuando falta menos de uno: en el
// último minuto es cuando el dato importa de verdad (el cliente está por
// perder la conexión) y "0 min" no diría nada útil.
// bloqueado manda sobre todo lo demás: sin importar qué tiempo tuviera, no
// tiene acceso. Y "Sin sesión" es un equipo asociado a la red pero sin sesión
// activa (típicamente se le agotó el tiempo y no volvió a pasar por el portal):
// sigue viéndose el WiFi, pero no navega.
export function textoTiempoSesion(
    segundosRestantes: number | null,
    sinVencimiento: boolean,
    bloqueado = false
): string {
    if (bloqueado) return "Bloqueado";
    if (sinVencimiento) return "Sin límite";
    if (segundosRestantes === null) return "Sin sesión";
    if (segundosRestantes <= 0) return "Vencida";
    if (segundosRestantes < 60) return `${segundosRestantes} s`;
    return `${Math.floor(segundosRestantes / 60)} min`;
}

// Cuánto se le asignó a la sesión, para mostrarlo junto al tiempo restante.
// null = nunca se personalizó, vale la duración del sistema.
export function textoTiempoAsignado(minutosAsignados: number | null, minutosPorDefecto: number): string {
    const minutos = minutosAsignados ?? minutosPorDefecto;
    return minutos === 0 ? "sin límite" : `de ${minutos} min`;
}
