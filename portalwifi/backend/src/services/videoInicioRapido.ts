import fs from "fs";

// Mueve el índice de un MP4/MOV (la caja `moov`) al principio del archivo,
// lo que ffmpeg llama "-movflags +faststart".
//
// Por qué (05-10-2026): la publicidad tardaba en arrancar en el portal. El
// video subido tenía el índice AL FINAL, detrás de los 4 MB de imagen, y sin
// el índice el teléfono no puede mostrar ni el primer cuadro: tenía que bajar
// el archivo entero antes de empezar. Con el índice adelante arranca apenas
// llegan los primeros KB.
//
// No se recodifica nada: sólo se reordenan las cajas y se corrigen los
// punteros de `stco`/`co64` (dónde empieza cada trozo de imagen y sonido),
// que se corren exactamente lo que mide el índice. Así no hace falta meter
// ffmpeg en el contenedor.

interface Caja {
    tipo: string;
    inicio: number;
    tamano: number;
}

function leerCajas(buf: Buffer, desde: number, hasta: number): Caja[] | null {
    const cajas: Caja[] = [];
    let i = desde;
    while (i + 8 <= hasta) {
        let tamano = buf.readUInt32BE(i);
        const tipo = buf.toString("latin1", i + 4, i + 8);
        if (tamano === 1) {
            if (i + 16 > hasta) return null;
            tamano = Number(buf.readBigUInt64BE(i + 8));
        } else if (tamano === 0) {
            tamano = hasta - i;
        }
        if (tamano < 8 || i + tamano > hasta) return null;
        cajas.push({ tipo, inicio: i, tamano });
        i += tamano;
    }
    return cajas;
}

// Lee sólo las cabeceras de las cajas de primer nivel, sin cargar el archivo.
async function cajasDelArchivo(ruta: string): Promise<Caja[] | null> {
    const fh = await fs.promises.open(ruta, "r");
    try {
        const { size } = await fh.stat();
        const cajas: Caja[] = [];
        const cab = Buffer.alloc(16);
        let i = 0;
        while (i + 8 <= size) {
            await fh.read(cab, 0, 16, i);
            let tamano = cab.readUInt32BE(0);
            const tipo = cab.toString("latin1", 4, 8);
            if (tamano === 1) tamano = Number(cab.readBigUInt64BE(8));
            else if (tamano === 0) tamano = size - i;
            if (tamano < 8 || i + tamano > size) return null;
            cajas.push({ tipo, inicio: i, tamano });
            i += tamano;
        }
        return cajas;
    } finally {
        await fh.close();
    }
}

const CONTENEDORES = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

// Corre `delta` bytes todos los punteros a datos que hay dentro del índice.
function corregirPunteros(moov: Buffer, desde: number, hasta: number, delta: number): boolean {
    const cajas = leerCajas(moov, desde, hasta);
    if (!cajas) return false;
    for (const c of cajas) {
        const cuerpo = c.inicio + 8;
        if (CONTENEDORES.has(c.tipo)) {
            if (!corregirPunteros(moov, cuerpo, c.inicio + c.tamano, delta)) return false;
        } else if (c.tipo === "stco") {
            const n = moov.readUInt32BE(cuerpo + 4);
            for (let k = 0; k < n; k++) {
                const p = cuerpo + 8 + k * 4;
                const nuevo = moov.readUInt32BE(p) + delta;
                if (nuevo > 0xffffffff) return false;
                moov.writeUInt32BE(nuevo, p);
            }
        } else if (c.tipo === "co64") {
            const n = moov.readUInt32BE(cuerpo + 4);
            for (let k = 0; k < n; k++) {
                const p = cuerpo + 8 + k * 8;
                moov.writeBigUInt64BE(moov.readBigUInt64BE(p) + BigInt(delta), p);
            }
        }
    }
    return true;
}

async function copiarTramo(origen: fs.promises.FileHandle, destino: fs.promises.FileHandle, inicio: number, largo: number) {
    const trozo = Buffer.alloc(1024 * 1024);
    let hecho = 0;
    while (hecho < largo) {
        const n = Math.min(trozo.length, largo - hecho);
        const { bytesRead } = await origen.read(trozo, 0, n, inicio + hecho);
        if (bytesRead <= 0) throw new Error("archivo truncado");
        await destino.write(trozo, 0, bytesRead);
        hecho += bytesRead;
    }
}

// Devuelve true si reordenó el archivo, false si ya estaba bien o no se pudo
// (formato raro: en ese caso el archivo queda exactamente como estaba).
export async function moverIndiceAlPrincipio(ruta: string): Promise<boolean> {
    const cajas = await cajasDelArchivo(ruta);
    if (!cajas) return false;
    const moov = cajas.find((c) => c.tipo === "moov");
    const primerMdat = cajas.find((c) => c.tipo === "mdat");
    if (!moov || !primerMdat || moov.inicio < primerMdat.inicio) return false;

    const origen = await fs.promises.open(ruta, "r");
    const temporal = `${ruta}.reordenando`;
    try {
        const indice = Buffer.alloc(moov.tamano);
        await origen.read(indice, 0, moov.tamano, moov.inicio);
        // Todo lo que está entre el principio del primer mdat y el moov se
        // corre hacia adelante exactamente lo que mide el moov.
        if (!corregirPunteros(indice, 8, indice.length, moov.tamano)) return false;

        const destino = await fs.promises.open(temporal, "w");
        try {
            for (const c of cajas) {
                if (c === primerMdat) await destino.write(indice);
                if (c !== moov) await copiarTramo(origen, destino, c.inicio, c.tamano);
            }
        } finally {
            await destino.close();
        }
    } catch (err) {
        await fs.promises.rm(temporal, { force: true });
        throw err;
    } finally {
        await origen.close();
    }
    await fs.promises.rename(temporal, ruta);
    return true;
}
