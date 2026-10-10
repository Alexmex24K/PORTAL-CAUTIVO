// Cómo se escribe una velocidad en pantalla.
//
// El 0 significa "sin límite" en todo el sistema (lo mismo que 0 minutos en el
// tiempo de sesión). Antes se mostraba como "∞/∞ Mbps": un símbolo que hay que
// saber interpretar y que además no coincidía con lo que dice el resto del
// panel, donde lo ilimitado se llama "Sin límite".
//
// Que las dos mitades puedan ser distintas es raro pero posible —bajada
// ilimitada y subida con tope—, así que ese caso también se dice con palabras
// en vez de mezclar un símbolo con un número.
export function textoAnchoDeBanda(down: number, up: number): string {
    if (down === 0 && up === 0) return "Sin límite";
    if (down === 0) return `Sin límite/${up} Mbps`;
    if (up === 0) return `${down}/Sin límite Mbps`;
    return `${down}/${up} Mbps`;
}
