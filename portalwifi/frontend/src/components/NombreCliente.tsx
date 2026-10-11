// El nombre que escribió la persona en el portal (1.28.0), sombreado en azul.
//
// Pasa cuando la API de cédulas no resolvió su cédula en sus 2 intentos y el
// portal se lo pidió. Se marca para distinguirlo de un nombre del registro
// civil: lo escribió el cliente y nadie lo verificó.
export function NombreCliente({ nombre, porCliente }: { nombre: string; porCliente?: boolean }) {
    if (!porCliente) return <>{nombre}</>;
    return (
        <span className="nombre-cliente" title="Nombre escrito por el cliente en el portal">
            {nombre}
        </span>
    );
}

// La leyenda del subtítulo, junto a "Exclusivo". Sólo se muestra si en la
// lista hay al menos uno: una leyenda de algo que no está es texto de más.
export function LeyendaNombreCliente() {
    return <span className="leyenda-nombre-cliente">Escrito por el cliente</span>;
}
