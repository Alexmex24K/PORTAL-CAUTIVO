import type { EquipoRecordado } from "../api/types";

// Cómo se nombra un equipo cuando tiene que entrar en UNA sola línea: el
// desplegable del diálogo de bloqueo, un aviso. Donde hay dos renglones —la
// tabla, la ficha del editor— el nombre va arriba y la dirección debajo.
//
// La dirección sola no le dice nada a nadie: para elegir qué equipo bloquear,
// el administrador necesita saber cuál es el teléfono y cuál la tablet. Va
// entre paréntesis, como el dato de respaldo que es.
//
// Cuando no se sabe el nombre queda la dirección sola. No se pone una palabra
// en su lugar: sería anunciar en cada línea que falta un dato, sin agregar
// nada a lo que ya se ve.
export function etiquetaEquipo(equipo: EquipoRecordado): string {
    return equipo.dispositivo ? `${equipo.dispositivo} (${equipo.mac})` : equipo.mac;
}
