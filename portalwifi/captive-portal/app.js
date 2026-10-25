(function () {
    "use strict";

    // Parámetros que UniFi agrega al redirigir al cliente hacia esta página:
    // id=MAC del cliente, ap=MAC del AP, ssid=nombre de la red, url=destino
    // original. Referencia: Ubiquiti Help Center, "External Hotspot API for
    // Authorization Clients". Requiere tener desactivado "Encrypted URL" en
    // el Guest Hotspot de UniFi (si no, estos parámetros vienen cifrados).
    var CLAVE_PARAMS = "portalwifi_params";
    var CLAVE_SELLO = "portalwifi_salidas";

    // Se guardan antes de limpiar la URL, y se releen de acá si el cliente
    // recarga la página: si no, tras la limpieza el `id` se perdería y el
    // registro saldría con la MAC de prueba en vez de la real — el cliente
    // quedaría registrado pero sin internet, y entraría una MAC basura a la
    // base de datos.
    //
    // Se guarda en DOS lados a propósito:
    //
    //   sessionStorage  lo normal, pero el navegador del portal cautivo de iOS
    //                   (Captive Network Assistant) es un WebView restringido
    //                   y puede lanzar SecurityError al tocarlo. Comprobado:
    //                   con el almacenamiento bloqueado, una recarga perdía la
    //                   MAC del cliente.
    //
    //   window.name     sobrevive a recargas dentro de la misma pestaña y no
    //                   depende de permisos de almacenamiento, así que
    //                   funciona justamente donde el otro falla.
    var PREFIJO_NOMBRE = "portalwifi:";

    // CUÁNTAS VECES SE SOLTÓ A ESTE TELÉFONO Y VOLVIÓ.
    //
    // Soltar al teléfono es navegar a la dirección que pedía. Si el AP todavía
    // lo intercepta, esa navegación termina de vuelta en el portal, /check dice
    // "activo" y el portal lo suelta otra vez: un lazo. Medido el 07-09-2026 a
    // las 18:48:03, un Android real dio TRES vueltas dentro del mismo segundo y
    // terminó en 429 —la zona api_validate es de 15 por minuto y la comparten
    // TODOS los invitados del local, así que un teléfono en lazo puede dejar
    // sin portal a los demás—.
    //
    // No se puede saber si el AP ya deja pasar: /paso-libre pregunta por el
    // flag `authorized` del CONTROLADOR, que se enciende apenas acepta la
    // orden, no cuando el punto de acceso la programa. Como no hay forma de
    // saberlo, lo que se acota es cuántas veces se intenta.
    //
    // El sello viaja PEGADO a los parámetros, no aparte, justamente porque
    // guardarParams() se ejecuta en la primera carga de la página, antes de que
    // nadie lea nada: si viviera suelto en window.name, esa llamada lo pisaría
    // en cada recarga y el contador se quedaría en cero para siempre.
    var SEPARADOR_SELLO = "\u0001salidas=";
    var MAX_SALIDAS = 2;
    // Diez minutos: más que el rato que tarda un AP en ponerse al día, y menos
    // que la sesión de 30, así que un invitado que vuelve más tarde arranca con
    // el presupuesto entero.
    var OLVIDAR_SALIDAS_MS = 600000;

    function leerSello() {
        var crudo = "";
        try {
            crudo = sessionStorage.getItem(CLAVE_SELLO) || "";
        } catch (e) {
            // Sin almacenamiento: queda lo que haya en window.name.
        }
        if (!crudo) {
            try {
                var n = window.name || "";
                var corte = n.indexOf(SEPARADOR_SELLO);
                if (corte >= 0) crudo = n.slice(corte + SEPARADOR_SELLO.length);
            } catch (e) {
                // Nada más que intentar.
            }
        }
        var partes = String(crudo).split(",");
        var veces = parseInt(partes[0], 10);
        var cuando = parseInt(partes[1], 10);
        if (!veces || !cuando) return 0;
        // Un sello viejo no cuenta: es de otra visita, no de este lazo.
        if (Date.now() - cuando > OLVIDAR_SALIDAS_MS) return 0;
        return veces;
    }

    function escribirSello(veces) {
        var valor = veces > 0 ? veces + "," + Date.now() : "";
        try {
            if (valor) sessionStorage.setItem(CLAVE_SELLO, valor);
            else sessionStorage.removeItem(CLAVE_SELLO);
        } catch (e) {
            // Queda el respaldo de window.name.
        }
        try {
            var n = window.name || "";
            var corte = n.indexOf(SEPARADOR_SELLO);
            var base = corte >= 0 ? n.slice(0, corte) : n;
            window.name = valor ? base + SEPARADOR_SELLO + valor : base;
        } catch (e) {
            // Si no se puede escribir, se pierde el freno pero no se rompe nada.
        }
    }

    // Una autorización pedida A MANO (registrarse, o tocar "Conectarme") es una
    // persona esperando, no el lazo automático: se le devuelve el presupuesto
    // entero. El freno es contra las vueltas que da el portal solo.
    function reiniciarSello() {
        escribirSello(0);
    }

    // Devuelve si quedó guardado en algún lado. De eso depende que se pueda
    // limpiar la URL o no.
    function guardarParams(busqueda) {
        var guardado = false;
        try {
            sessionStorage.setItem(CLAVE_PARAMS, busqueda);
            guardado = true;
        } catch (e) {
            // Sin permiso de almacenamiento: queda el respaldo de window.name.
        }
        try {
            // Se rescata el sello ANTES de pisar window.name. Sin esto, la
            // recarga que provoca el propio AP al interceptar borraría la
            // cuenta de vueltas justo cuando hace falta leerla.
            var previo = window.name || "";
            var corte = previo.indexOf(SEPARADOR_SELLO);
            var sello = corte >= 0 ? previo.slice(corte) : "";
            window.name = PREFIJO_NOMBRE + busqueda + sello;
            guardado = true;
        } catch (e) {
            // Ninguno de los dos: la URL no se va a poder limpiar.
        }
        return guardado;
    }

    function paramsGuardados() {
        try {
            var deSesion = sessionStorage.getItem(CLAVE_PARAMS);
            if (deSesion) return deSesion;
        } catch (e) {
            // Se sigue con el respaldo.
        }
        try {
            if (window.name && window.name.indexOf(PREFIJO_NOMBRE) === 0) {
                var guardado = window.name.slice(PREFIJO_NOMBRE.length);
                var corte = guardado.indexOf(SEPARADOR_SELLO);
                return corte >= 0 ? guardado.slice(0, corte) : guardado;
            }
        } catch (e) {
            // Nada más que intentar.
        }
        return "";
    }

    var busquedaActual = window.location.search;
    var sePudoGuardar = false;
    if (busquedaActual && busquedaActual.length > 1) {
        sePudoGuardar = guardarParams(busquedaActual);
    }
    var params = new URLSearchParams(busquedaActual && busquedaActual.length > 1 ? busquedaActual : paramsGuardados());

    // Se borra la parte visible de la URL.
    //
    // El navegador del portal cautivo del teléfono muestra la dirección
    // mientras carga, y ahí quedaba a la vista la MAC del equipo del cliente y
    // la del punto de acceso. Nada de eso le sirve al invitado y no tiene por
    // qué verlo. El host (la IP del servidor) lo pone el navegador y no se
    // puede quitar desde acá: para que muestre un nombre, UniFi tiene que
    // redirigir a un nombre — ver docs/unifi-setup.md.
    //
    // Solo se limpia si los parámetros quedaron guardados en algún lado. Si el
    // navegador bloqueó las dos formas de guardarlos, la URL se deja como
    // está: que se vean las MAC es feo, pero borrarlas ahí dejaría al cliente
    // sin poder registrarse tras una recarga, y eso es peor.
    try {
        if (sePudoGuardar && window.history && window.history.replaceState && busquedaActual) {
            // El "#" se conserva: si la persona ya abrió la política de
            // privacidad (#privacidad) antes de que arrancara el script,
            // borrarlo le cerraría la ventana en la cara.
            window.history.replaceState(null, "", window.location.pathname + window.location.hash);
        }
    } catch (e) {
        // Si el navegador no lo permite, la URL queda como estaba: es cosmético.
    }

    // "00:00:00:00:00:00" es un valor de prueba para cuando esta página se abre
    // directamente (sin pasar por el redirect real de UniFi, que todavía no
    // está conectado). En producción, UniFi siempre manda un id (MAC) real.
    var clientMac = params.get("id") || "00:00:00:00:00:00";

    var unifiExtras = {
        apMac: params.get("ap") || undefined,
        ssidName: params.get("ssid") || undefined,
        redirectUrl: destinoSeguro(params.get("url")) || undefined,
    };

    var elCargando = document.getElementById("estado-cargando");
    var elFormRegistro = document.getElementById("form-registro");
    var elPanelConocido = document.getElementById("panel-conocido");
    var elPanelCooldown = document.getElementById("panel-cooldown");
    var elCooldownSegundos = document.getElementById("cooldown-segundos");
    var elPanelBloqueado = document.getElementById("panel-bloqueado");
    var elMensaje = document.getElementById("mensaje");
    var elPanelPromo = document.getElementById("panel-promo");
    var elPromoImg = document.getElementById("promo-img");
    var elPromoVideo = document.getElementById("promo-video");

    // Cuánto dura la publicidad antes de que se habilite el botón para salir.
    //
    // Una imagen fija se entiende de un vistazo; un GIF o un video necesitan
    // correr para que se vea el mensaje completo, así que se les da el doble.
    // El panel de administración ya avisa que el video no debe pasar de 10
    // segundos.
    //
    // El botón arranca bloqueado justamente para esto: si se pudiera salir al
    // instante, la publicidad no la vería nadie.
    var DURACION_PROMO_IMAGEN_MS = 5000;
    var DURACION_PROMO_ANIMADA_MS = 10000;

    // Un GIF llega como imagen, no como video, pero es animado: necesita el
    // tiempo largo igual que un video.
    //
    // El GIF se reconoce por el tipo que manda el servidor. Antes se miraba si
    // la dirección terminaba en .gif, pero la dirección es
    // /api/portal/promo/archivo?v=..., así que un GIF se mostraba 5 s (1.16.0).
    function duracionDeLaPromo(promo) {
        if (promo.tipo === "video" || promo.tipo === "gif") return DURACION_PROMO_ANIMADA_MS;
        return DURACION_PROMO_IMAGEN_MS;
    }

    // Se consulta apenas carga la página (en paralelo con verificarEstado),
    // para no perder tiempo pidiéndolo recién cuando el registro ya terminó.
    var promoActiva = null;

    fetch("/api/portal/promo")
        .then(function (res) {
            return res.json();
        })
        .then(function (data) {
            promoActiva = data.activo ? data : null;
            precargarPromo(promoActiva);
        })
        .catch(function () {
            promoActiva = null;
        });

    // La publicidad se empieza a bajar mientras la persona llena el
    // formulario. Antes se pedía recién al terminar el registro, y en un WiFi
    // cargado el video de 4 MB tardaba varios segundos en arrancar: la gente
    // veía la pantalla negra y creía que no había internet (05-10-2026).
    var promoPrecargada = null;

    function precargarPromo(promo) {
        if (!promo) return;
        try {
            if (promo.tipo === "video") {
                elPromoVideo.preload = "auto";
                elPromoVideo.src = promo.url;
                elPromoVideo.load();
            } else {
                elPromoImg.src = promo.url;
            }
            promoPrecargada = promo.url;
        } catch (e) {
            promoPrecargada = null;
        }
    }

    var inputNacionalidad = document.getElementById("input-nacionalidad");
    var filaNombreEntidad = document.getElementById("fila-nombre-entidad");
    var inputNombreEntidad = document.getElementById("input-nombre-entidad");
    var ayudaNombreEntidad = document.getElementById("ayuda-nombre-entidad");
    var inputCedula = document.getElementById("input-cedula");
    var inputTelefono = document.getElementById("input-telefono");
    var ayudaTelefono = document.getElementById("ayuda-telefono");
    var ayudaCedula = document.getElementById("ayuda-cedula");
    var btnRegistrar = document.getElementById("btn-registrar");
    var elPanelNombre = document.getElementById("panel-nombre");
    var elFormNombre = document.getElementById("form-nombre");
    var inputNombre = document.getElementById("input-nombre");
    var btnNombre = document.getElementById("btn-nombre");
    var ayudaNombre = document.getElementById("ayuda-nombre");
    var btnReconectar = document.getElementById("btn-reconectar");
    var elPanelConectado = document.getElementById("panel-conectado");

    // Conecta un manejador SOLO si el elemento existe.
    //
    // POR QUE HACE FALTA. Todo este archivo corre dentro de una función que se
    // ejecuta de arriba abajo, y la última línea es la que consulta al servidor
    // y decide qué mostrar. Si algo revienta antes —por ejemplo, un
    // addEventListener sobre un elemento que no está— esa última línea NUNCA
    // se ejecuta y el invitado se queda mirando una tarjeta VACÍA: ni
    // formulario, ni mensaje, ni explicación.
    //
    // Y basta con que el teléfono tenga guardada una versión anterior del HTML
    // mientras descarga el JavaScript nuevo, cosa que pasa cada vez que se
    // cambian los dos archivos juntos.
    function alTocar(elemento, manejador) {
        if (elemento && elemento.addEventListener) {
            elemento.addEventListener("click", manejador);
        }
    }

    function ocultarTodosLosPaneles() {
        elCargando.classList.add("oculto");
        elFormRegistro.classList.add("oculto");
        elPanelConocido.classList.add("oculto");
        elPanelCooldown.classList.add("oculto");
        elPanelBloqueado.classList.add("oculto");
        elPanelPromo.classList.add("oculto");
        elPanelConectado.classList.add("oculto");
    }

    function mostrarMensaje(texto, tipo) {
        elMensaje.textContent = texto;
        elMensaje.className = "mensaje" + (tipo ? " " + tipo : "");
    }

    // Cuánto se muestra la pantalla de conectado antes de soltar al teléfono.
    //
    // Con 1,5 segundos no alcanzaba: la autorización todavía no había viajado
    // del controlador UniFi al punto de acceso, el AP interceptaba la salida y
    // devolvía el portal encima del mensaje. Medido en un iPhone real el 31 de
    // agosto de 2026:
    //
    //     16:57:27  POST /api/portal/register            -> 200
    //     16:57:29  GET  /guest/...hotspot-detect.html   -> 302   (aún sin autorizar)
    //     16:57:29  GET  /portal/?...                    -> 200   (el portal vuelve)
    //
    // HISTORIAL DE ESTE NÚMERO, para no volver a bajarlo sin saber qué pasa.
    //
    // Se probaron tres valores contra teléfonos reales, y los dos primeros
    // fallaron igual: el teléfono sale antes de que la autorización llegue del
    // controlador UniFi al punto de acceso, el AP lo intercepta como a
    // cualquier desconocido y le devuelve el portal ENCIMA del mensaje de
    // conectado. La persona ve que "vuelve a la pantalla de espera" y cree que
    // no funcionó, aunque su acceso ya esté concedido.
    //
    //   1500 ms  falló (31-08-2026)
    //   2000 ms  falló (31-08-2026), medido en el registro de nginx:
    //              20:58:54  POST /api/portal/register  -> 200
    //              20:58:56  GET  /guest/s/default/     -> 302   (aún intercepta)
    //              20:58:56  GET  /portal/              -> 200   (el portal vuelve)
    //   5000 ms  TAMBIÉN falló. Medido el 03-09-2026 sobre 25 registros reales:
    //            9 de ellos fueron interceptados de nuevo a los 5 o 6 segundos.
    //            Uno de esos casos, un iPhone:
    //              17:09:25  sesión creada (registro correcto)
    //              17:09:30  GET /guest/s/default/  -> 302  (el AP aún no lo deja)
    //              17:09:31  GET /portal/           -> 200  (el portal vuelve)
    //
    // CONCLUSIÓN: no hay número bueno. La orden de autorizar tarda un tiempo
    // VARIABLE en llegar del controlador al punto de acceso, así que cualquier
    // reloj fijo va a estar corto una parte de las veces. Por eso ya no se
    // adivina: se pregunta hasta que el AP confirme, en salirCuandoElApDejePasar.
    //
    // Estos tres valores son el marco de esa consulta, no una espera fija.

    // Mínimo en pantalla, para que el mensaje "¡Listo!" alcance a leerse.
    var ESPERA_MINIMA_MS = 2000;

    // Techo. Si el controlador no responde o el AP nunca confirma, igual se
    // suelta al teléfono: mejor intentarlo que dejar a la persona encerrada.
    var ESPERA_MAXIMA_MS = 20000;

    // Cada cuánto se pregunta. La respuesta está cacheada 5 s en el servidor y
    // se comparte entre todos los que estén preguntando a la vez.
    var INTERVALO_CONSULTA_MS = 1500;

    // Sólo se redirige a páginas web normales (1.28.1). La dirección viene en
    // el enlace del portal y cualquiera puede escribir lo que quiera ahí: con
    // "javascript:..." el navegador ejecutaba código en vez de abrir una
    // página. Cualquier cosa que no sea http o https se ignora.
    function destinoSeguro(texto) {
        if (!texto) return null;
        try {
            var u = new URL(String(texto));
            return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
        } catch (e) {
            return null;
        }
    }

    function redirigir(destino) {
        window.location.href = destinoSeguro(destino) || "https://www.google.com";
    }

    // Se llega acá cuando el portal ya soltó al teléfono MAX_SALIDAS veces y el
    // punto de acceso lo devolvió todas. Insistir no sirve: lo único que se
    // consigue es otra vuelta del lazo.
    //
    // Casi siempre la persona YA tiene internet en este punto —la autorización
    // salió bien, al AP le está costando ponerse al día— así que la ventana se
    // le va a cerrar sola en cuanto el sistema operativo lo note. Lo que hace
    // falta es decírselo, y no dejarla mirando una pantalla que no se mueve.
    function quedarseQuieto() {
        ocultarTodosLosPaneles();
        elPanelConectado.classList.remove("oculto");
        mostrarMensaje(
            "Ya podés navegar. Si esta ventana no se cierra sola, cerrala y seguí usando el teléfono.",
            "ok"
        );

        // NUNCA dejar el botón gris acá. Se deshabilita al tocarlo (más abajo)
        // y sólo se rehabilita en las ramas de error: si la persona llegó a esta
        // pantalla justo después de tocarlo, se quedaba con el único control de
        // la pantalla muerto y sin nada que hacer.
        if (btnReconectar) btnReconectar.disabled = false;
    }

    // Suelta al teléfono recién cuando el punto de acceso lo está dejando pasar.
    //
    // `esperaMinima` es cuánto tiene que verse la pantalla como mínimo antes de
    // soltar: 2 segundos en la pantalla de conectado, y 0 después de la
    // publicidad, que ya estuvo sus 5 o 10 segundos a la vista.
    //
    // Nunca deja a nadie encerrado: si el servidor no contesta se reintenta, y
    // al llegar al techo se sale igual.
    // `alAgotarseElTecho` es opcional. Sin ella, al llegar al techo se redirige,
    // que es lo correcto para quien acaba de registrarse: la autorización salió
    // bien y lo único que falta es que el AP termine de enterarse.
    //
    // Pero desde la rama "activo" redirigir a ciegas arma un lazo: el AP sigue
    // interceptando, devuelve el portal, /check vuelve a decir "activo" y
    // empiezan otros veinte segundos, una y otra vez mientras dure la sesión.
    // Por eso esa rama pasa su propia salida.
    function salirCuandoElApDejePasar(destino, esperaMinima, alAgotarseElTecho) {
        var arranque = Date.now();
        var yaSalio = false;
        var minimo = esperaMinima || 0;

        function salir() {
            if (yaSalio) return;
            yaSalio = true;

            // Cada salida gasta una del presupuesto. Si ya se gastaron todas es
            // porque las anteriores volvieron interceptadas: insistir sólo haría
            // girar el lazo otra vez y gastar del límite compartido del local.
            var vueltas = leerSello();
            if (vueltas >= MAX_SALIDAS) {
                quedarseQuieto();
                return;
            }
            escribirSello(vueltas + 1);
            redirigir(destino);
        }

        function agotado() {
            if (yaSalio) return;
            yaSalio = true;
            if (alAgotarseElTecho) alAgotarseElTecho();
            else redirigir(destino);
        }

        function reintentar() {
            if (!yaSalio) setTimeout(consultar, INTERVALO_CONSULTA_MS);
        }

        function consultar() {
            if (yaSalio) return;
            if (Date.now() - arranque >= ESPERA_MAXIMA_MS) {
                agotado();
                return;
            }

            fetch("/api/portal/paso-libre?mac=" + encodeURIComponent(clientMac))
                .then(function (res) {
                    return res.json();
                })
                .then(function (data) {
                    if (yaSalio) return;
                    if (data && data.listo) {
                        var falta = minimo - (Date.now() - arranque);
                        if (falta > 0) setTimeout(salir, falta);
                        else salir();
                        return;
                    }
                    reintentar();
                })
                .catch(reintentar);
        }

        consultar();
    }

    // Cuántos dígitos admite cada tipo de documento. Tiene que coincidir con
    // LARGOS_DE_DOCUMENTO del backend (cedulaLookupService): las cédulas de
    // personas (V y E) van de 7 a 8 dígitos, y los documentos de empresas y
    // organismos llegan a 9.
    var LARGOS_DE_DOCUMENTO = {
        V: [7, 8],
        E: [7, 8],
        J: [7, 8, 9],
        G: [7, 8, 9],
        P: [7, 8, 9],
    };

    // V y E son documentos de personas: su nombre lo resuelve el registro civil.
    // El resto (J, G, P) son empresas y organismos, y ese dato sólo lo tiene
    // quien se está registrando, así que hay que pedírselo.
    function pideNombreDeEntidad() {
        return inputNacionalidad.value !== "V" && inputNacionalidad.value !== "E";
    }

    // Al menos dos LETRAS, no dos caracteres. Es lo que descarta un renglón de
    // símbolos ("...", "---") sin tener que enumerar cuáles se aceptan: el
    // nombre de una empresa bien puede llevar puntos, comas, números o &.
    function nombreDeEntidadValido(texto) {
        var limpio = String(texto || "").replace(/\s+/g, " ").trim();
        if (!limpio) return false;
        var letras = limpio.match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g);
        return letras !== null && letras.length >= 2;
    }

    function largosPermitidos() {
        return LARGOS_DE_DOCUMENTO[inputNacionalidad.value] || [7, 8, 9];
    }

    function validarFormulario() {
        var digitos = inputCedula.value.replace(/\D/g, "").length;
        var permitidos = largosPermitidos();
        var cedulaValida = permitidos.indexOf(digitos) !== -1;
        var telefonoValido = inputTelefono.value.length === 11;

        // El máximo cambia con el tipo elegido: si alguien escribió 9 dígitos
        // con J y después cambia a V, el campo se recorta solo en vez de
        // quedarse en un estado que nunca va a poder enviar.
        var maximo = permitidos[permitidos.length - 1];
        inputCedula.maxLength = maximo;
        if (inputCedula.value.length > maximo) {
            inputCedula.value = inputCedula.value.slice(0, maximo);
        }

        ayudaCedula.textContent =
            permitidos.length === 2
                ? "El documento " + inputNacionalidad.value + " lleva 7 u 8 dígitos."
                : "El documento " + inputNacionalidad.value + " lleva 7, 8 o 9 dígitos.";
        ayudaCedula.className = "ayuda" + (digitos > 0 && !cedulaValida ? " ayuda-error" : "");

        // El nombre sólo se pide para documentos que no son de personas. Cuando
        // se vuelve a V o E el campo se esconde Y se vacía: si quedara escrito,
        // se mandaría un nombre de empresa junto a una cédula de persona.
        var pideNombre = pideNombreDeEntidad();
        filaNombreEntidad.classList.toggle("oculto", !pideNombre);
        if (!pideNombre && inputNombreEntidad.value) {
            inputNombreEntidad.value = "";
        }

        var nombreOk = !pideNombre || nombreDeEntidadValido(inputNombreEntidad.value);
        if (pideNombre) {
            inputNombreEntidad.classList.toggle("campo-valido", nombreOk);
            var escribioAlgo = inputNombreEntidad.value.trim().length > 0;
            ayudaNombreEntidad.textContent = nombreOk
                ? "Escribí el nombre de la empresa u organismo."
                : "El nombre necesita al menos 2 letras.";
            ayudaNombreEntidad.className = "ayuda" + (escribioAlgo && !nombreOk ? " ayuda-error" : "");
        }

        // Borde rojo mientras el campo no esté completo/correcto, verde apenas lo está.
        inputCedula.classList.toggle("campo-valido", cedulaValida);
        inputTelefono.classList.toggle("campo-valido", telefonoValido);

        btnRegistrar.disabled = !(cedulaValida && telefonoValido && nombreOk);
        ayudaTelefono.className = "ayuda" + (inputTelefono.value.length > 0 && !telefonoValido ? " ayuda-error" : "");
    }

    // Cambiar el tipo de documento cambia los largos válidos, así que hay que
    // volver a evaluar lo que ya esté escrito.
    // ----- Selector de tipo de documento -----------------------------------
    //
    // El desplegable nativo lo dibuja el sistema operativo: no se le puede dar
    // estilo ni animarlo. Con cinco opciones de una letra, uno propio se ve
    // mejor y se usa mejor en el teléfono —se ven todas de un vistazo, sin la
    // rueda de iOS— así que se dibuja acá y el <select> queda detrás guardando
    // el valor.
    //
    // El select NO se borra a propósito: sigue siendo la única fuente del valor
    // (inputNacionalidad.value) y el que dispara los "change". Si algo de esto
    // fallara, se lo vuelve a mostrar y el formulario sigue andando.
    var selectorDoc = document.getElementById("selector-documento");
    var docBoton = document.getElementById("doc-boton");
    var docValor = document.getElementById("doc-valor");
    var docLista = document.getElementById("doc-lista");

    function cerrarListaDoc() {
        docLista.classList.add("oculto");
        docBoton.setAttribute("aria-expanded", "false");
    }

    function abrirListaDoc() {
        docLista.classList.remove("oculto");
        docBoton.setAttribute("aria-expanded", "true");
    }

    function armarSelectorDocumento() {
        if (!selectorDoc || !docBoton || !docLista) return;

        var opciones = inputNacionalidad.options;
        for (var i = 0; i < opciones.length; i++) {
            (function (valor) {
                var li = document.createElement("li");
                li.className = "doc-opcion";
                li.setAttribute("role", "option");
                li.setAttribute("tabindex", "-1");
                li.textContent = valor;
                li.addEventListener("click", function () {
                    inputNacionalidad.value = valor;
                    docValor.textContent = valor;
                    marcarOpcionActiva();
                    cerrarListaDoc();
                    // El resto del archivo escucha el "change" del select, así
                    // que se dispara a mano: nadie más tiene que enterarse de
                    // que el desplegable ahora es otro.
                    if (typeof Event === "function") {
                        inputNacionalidad.dispatchEvent(new Event("change"));
                    } else {
                        validarFormulario();
                    }
                    docBoton.focus();
                });
                docLista.appendChild(li);
            })(opciones[i].value);
        }

        docValor.textContent = inputNacionalidad.value;
        marcarOpcionActiva();

        docBoton.addEventListener("click", function (e) {
            e.stopPropagation();
            if (docLista.classList.contains("oculto")) abrirListaDoc();
            else cerrarListaDoc();
        });

        // Un toque afuera cierra. Sin esto, la lista se queda abierta tapando
        // el campo de la cédula.
        document.addEventListener("click", function (e) {
            if (!selectorDoc.contains(e.target)) cerrarListaDoc();
        });

        docBoton.addEventListener("keydown", function (e) {
            if (e.key === "Escape") cerrarListaDoc();
            if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
                abrirListaDoc();
            }
        });

        // Recién acá se cambia: hasta que el selector propio está armado, el
        // que se ve es el nativo. Así nunca queda un hueco sin control.
        selectorDoc.classList.remove("oculto");
        inputNacionalidad.classList.add("sin-js");
    }

    function marcarOpcionActiva() {
        var items = docLista.querySelectorAll(".doc-opcion");
        for (var i = 0; i < items.length; i++) {
            var activa = items[i].textContent === inputNacionalidad.value;
            items[i].classList.toggle("activa", activa);
            items[i].setAttribute("aria-selected", activa ? "true" : "false");
        }
    }

    armarSelectorDocumento();

    inputNacionalidad.addEventListener("change", validarFormulario);
    inputNombreEntidad.addEventListener("input", validarFormulario);

    inputCedula.addEventListener("input", function () {
        inputCedula.value = inputCedula.value.replace(/\D/g, "");
        validarFormulario();
    });

    // El HTML nunca permite tocar "Conectarme" si el teléfono no tiene
    // exactamente 11 dígitos (ni más ni menos) — el botón queda deshabilitado.
    inputTelefono.addEventListener("input", function () {
        inputTelefono.value = inputTelefono.value.replace(/\D/g, "").slice(0, 11);
        validarFormulario();
    });

    function autorizar(payload, endpoint) {
        return fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        }).then(function (res) {
            return res.json().then(function (data) {
                return { ok: res.ok, data: data };
            });
        });
    }

    // PUBLICIDAD VISTA
    //
    // Se le avisa al servidor cuando la publicidad se empieza a mostrar y
    // cuando termina, para medir en Estadísticas cuántas veces se vio y
    // cuántas completa. Si la persona cierra la ventana antes de que termine,
    // se mandan los segundos que alcanzó a ver (con sendBeacon, que sale aunque
    // la página se esté cerrando).
    //
    // Nada de esto puede trabar el portal: si el servidor no contesta, la
    // publicidad y la salida siguen igual.
    //
    // CARRUSEL (1.35.0): este aviso es el que gasta el turno. El servidor
    // contesta cuál publicidad le tocó (`alAsignar`); casi siempre es la que
    // ya se precargó (`esperado`).
    function registrarVistaDePromo(esperado, alAsignar) {
        var id = null;
        var inicio = Date.now();
        var cerrada = false;
        var pendiente = null;

        function enviar(completa) {
            var cuerpo = JSON.stringify({ completa: completa, segundos: (Date.now() - inicio) / 1000 });
            var url = "/api/portal/promo/vista/" + encodeURIComponent(id);
            try {
                if (!completa && navigator.sendBeacon) {
                    navigator.sendBeacon(url, new Blob([cuerpo], { type: "application/json" }));
                    return;
                }
                fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: cuerpo,
                    keepalive: true,
                }).catch(function () {});
            } catch (e) {
                /* sin registro: no es motivo para molestar a nadie */
            }
        }

        function cerrar(completa) {
            if (cerrada) return;
            cerrada = true;
            if (id) enviar(completa);
            else pendiente = completa;
        }

        try {
            fetch("/api/portal/promo/vista", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(esperado ? { mac: clientMac, esperado: esperado } : { mac: clientMac }),
            })
                .then(function (res) {
                    return res.json();
                })
                .then(function (data) {
                    id = data && data.id ? data.id : null;
                    if (id && pendiente !== null) enviar(pendiente);
                    alAsignar(data && data.archivo && data.archivo.url ? data.archivo : null);
                })
                .catch(function () {
                    alAsignar(null);
                });
        } catch (e) {
            alAsignar(null);
        }

        function alOcultarse() {
            if (document.visibilityState === "hidden") cerrar(false);
        }
        document.addEventListener("visibilitychange", alOcultarse);
        window.addEventListener("pagehide", function () {
            cerrar(false);
        });

        return {
            completa: function () {
                document.removeEventListener("visibilitychange", alOcultarse);
                cerrar(true);
            },
        };
    }

    // Cuánto se espera la respuesta del turno antes de mostrar la precargada.
    var ESPERA_TURNO_MS = 1500;

    function mostrarPromo(precargada, redirectUrl) {
        ocultarTodosLosPaneles();
        elPanelPromo.classList.remove("oculto");

        // Se muestra la que asigne el servidor; si no contesta a tiempo, la
        // precargada. Nunca se queda esperando.
        var elegida = null;
        var vista = registrarVistaDePromo(precargada.id, function (asignada) {
            if (elegida) return;
            elegida = asignada || precargada;
            exhibir(elegida);
        });
        setTimeout(function () {
            if (elegida) return;
            elegida = precargada;
            exhibir(elegida);
        }, ESPERA_TURNO_MS);

        var yaAvanzo = false;
        function avanzar() {
            if (yaAvanzo) return;
            yaAvanzo = true;
            vista.completa();
            // El mínimo NO es para que se lea la pantalla —la publicidad ya
            // estuvo sus 5 o 10 segundos a la vista— sino para darle aire al
            // punto de acceso. Con 0 el teléfono salía en cuanto /paso-libre
            // decía que sí, y como ese "sí" es del controlador y no del AP,
            // salía antes de tiempo: se lo interceptaba y volvía al portal. Es
            // exactamente lo que se reportó el 07-09-2026, "cuando se acaba la
            // publicidad devuelve al login del portal cautivo".
            //
            // El sondeo no se toca: sigue esperando el sí. Esto sólo agrega un
            // piso, así que nunca suelta a nadie ANTES que hoy.
            salirCuandoElApDejePasar(redirectUrl, ESPERA_MINIMA_MS);
        }

        function exhibir(promo) {
            if (promo.tipo === "video") {
                // Si ya se precargó, no se vuelve a asignar: eso tiraría lo bajado.
                if (promoPrecargada !== promo.url) elPromoVideo.src = promo.url;
                elPromoVideo.classList.remove("oculto");
                // Un GIF que el servidor convirtió a video (1.16.0) se repite
                // como el GIF original, durante el tiempo de una animación.
                elPromoVideo.loop = promo.bucle === true;
                relojDelVideo(avanzar, promo.bucle === true);
                // autoplay con muted+playsinline (ya en el HTML) para que los
                // navegadores de celular lo dejen arrancar solo, sin toque previo.
                elPromoVideo.play().catch(function () {});
            } else {
                if (promoPrecargada !== promo.url) elPromoImg.src = promo.url;
                elPromoImg.classList.remove("oculto");
                setTimeout(avanzar, duracionDeLaPromo(promo));
            }
        }
    }

    // CUÁNDO TERMINA UN VIDEO (1.13.1)
    //
    // Antes había un reloj fijo de 10 segundos que arrancaba al MOSTRAR la
    // pantalla, no cuando el video empezaba a correr. Lo que tardaba en
    // arrancar (bajar, decodificar) se lo comía el final: "el portal se cierra
    // antes de que se acabe el video" (05-10-2026).
    //
    // Ahora manda el video: se sale cuando termina (ended). El reloj sólo
    // está de red de seguridad, y se cuenta desde que el video corre de
    // verdad, con lo que le falta más un margen. Si se traba a mitad de
    // camino, el reloj se frena mientras espera.
    //
    // Nadie puede quedar atrapado: si el video nunca arranca (el teléfono no
    // deja reproducir solo, el archivo no llega), se sale a los 10 segundos
    // como siempre; y pase lo que pase, a los 30 segundos se sale igual.
    var VIDEO_MARGEN_MS = 1500;
    var VIDEO_TECHO_MS = 30000;

    //
    // En bucle (un GIF convertido) no hay "ended": dura lo mismo que una
    // animación, contado desde que empieza a correr.
    function relojDelVideo(avanzar, bucle) {
        var terminado = false;
        var reloj = null;
        var arranco = false;

        function terminar() {
            if (terminado) return;
            terminado = true;
            if (reloj) clearTimeout(reloj);
            clearTimeout(techo);
            clearTimeout(sinArrancar);
            elPromoVideo.onended = null;
            elPromoVideo.onplaying = null;
            elPromoVideo.onwaiting = null;
            avanzar();
        }

        function programar() {
            if (bucle) {
                if (!reloj) reloj = setTimeout(terminar, DURACION_PROMO_ANIMADA_MS);
                return;
            }
            if (reloj) clearTimeout(reloj);
            var dur = elPromoVideo.duration;
            var falta =
                isFinite(dur) && dur > 0
                    ? Math.max(0, dur - elPromoVideo.currentTime) * 1000
                    : DURACION_PROMO_ANIMADA_MS;
            reloj = setTimeout(terminar, falta + VIDEO_MARGEN_MS);
        }

        var sinArrancar = setTimeout(function () {
            if (!arranco) terminar();
        }, DURACION_PROMO_ANIMADA_MS);
        var techo = setTimeout(terminar, VIDEO_TECHO_MS);

        elPromoVideo.onended = terminar;
        elPromoVideo.onplaying = function () {
            arranco = true;
            programar();
        };
        elPromoVideo.onwaiting = function () {
            if (bucle) return;
            if (reloj) clearTimeout(reloj);
            reloj = null;
        };
    }

    function manejarRespuestaConexion(resultado) {
        if (!resultado.ok || resultado.data.error) {
            mostrarMensaje(resultado.data.error || "No se pudo completar el registro. Intentá de nuevo.", "error");
            return false;
        }

        // Los datos quedaron guardados, pero el controlador de WiFi no confirmó
        // la autorización (por ejemplo, está caído): el cliente NO tiene
        // internet. Decirle "¡Conectado!" acá lo dejaría esperando algo que no
        // va a pasar, y terminaría creyendo que el WiFi del local no sirve.
        if (resultado.data.authorized === false) {
            mostrarMensaje(
                "Tus datos quedaron registrados, pero no se pudo activar el acceso a internet. " +
                    "Volvé a intentar en un momento o avisale al personal del local.",
                "error"
            );
            return false;
        }

        if (promoActiva) {
            mostrarPromo(promoActiva, resultado.data.redirectUrl);
            return true;
        }

        // EL FORMULARIO SE OCULTA. Sin esto la pantalla no cambia y parece
        // trabada: el botón queda deshabilitado, los campos siguen llenos y lo
        // único distinto es un renglón de texto. Antes no se notaba porque el
        // portal se iba enseguida a otra página; en iOS, que ya no redirige,
        // la persona se quedaba mirando el mismo formulario sin saber si su
        // registro había funcionado.
        ocultarTodosLosPaneles();

        // Pantalla de conectado, unos segundos, y después el teléfono se va
        // solo a la dirección que venía pidiendo. Es el equivalente sin
        // publicidad de lo que hace la promoción.
        //
        // LA ESPERA NO ES DECORATIVA. Después de registrar, la autorización
        // tiene que viajar del controlador UniFi al punto de acceso. Si el
        // teléfono sale antes de que eso llegue, el AP lo intercepta de nuevo y
        // le devuelve el portal encima del mensaje de conectado —pasó con 1,5
        // segundos, medido en un iPhone real el 31 de agosto de 2026—.
        //
        // Si alguna vez vuelve a verse el portal recargándose justo después de
        // registrarse, este número es lo primero que hay que subir.
        mostrarMensaje("", "");
        elPanelConectado.classList.remove("oculto");
        salirCuandoElApDejePasar(resultado.data.redirectUrl, ESPERA_MINIMA_MS);
        return true;
    }

    // ---- Pedido de nombre ----
    //
    // Aparece solo cuando el servidor responde `requiereNombre`: esa cédula no
    // la pudo resolver el registro civil después de varios intentos, así que la
    // única forma de saber cómo se llama la persona es preguntárselo.
    //
    // La validación se repite acá y en el servidor a propósito. Acá es para que
    // el botón no se habilite hasta que el nombre sirva, y allá porque el
    // navegador no es de fiar.
    var ultimoPayloadRegistro = null;
    // A dónde se reenvía con el nombre: al registro o a la reconexión, según
    // desde qué botón se pidió (1.28.0: la reconexión también lo pide).
    var endpointConNombre = "/api/portal/register";

    function nombreValido(texto) {
        var palabras = String(texto || "")
            .replace(/\s+/g, " ")
            .trim()
            .split(" ")
            .filter(function (p) {
                return p.length > 0;
            });

        // Nombre y apellido como mínimo (1.28.0: antes eran 3 palabras de 3
        // letras, y dejaba afuera nombres reales como "Ana Li").
        if (palabras.length < 2) return false;
        return palabras.every(function (p) {
            // 2 letras o más, y solo letras: ni números ni símbolos.
            return p.length >= 2 && /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+$/.test(p);
        });
    }

    function validarNombre() {
        var ok = nombreValido(inputNombre.value);
        btnNombre.disabled = !ok;
        ayudaNombre.textContent = ok
            ? "Tocá Listo para conectarte."
            : "Nombre y apellido, solo letras.";
    }

    function abrirPedidoDeNombre() {
        mostrarMensaje("", "");
        elPanelNombre.classList.remove("oculto");
        validarNombre();
        inputNombre.focus();
    }

    inputNombre.addEventListener("input", validarNombre);

    elFormNombre.addEventListener("submit", function (event) {
        event.preventDefault();
        if (btnNombre.disabled || !ultimoPayloadRegistro) {
            return;
        }

        btnNombre.disabled = true;
        ayudaNombre.textContent = "Verificando...";

        ultimoPayloadRegistro.nombre = inputNombre.value;

        autorizar(ultimoPayloadRegistro, endpointConNombre)
            .then(function (resultado) {
                // Si vuelve a pedirlo, el nombre no pasó la validación del
                // servidor: se deja la ventana abierta para corregirlo.
                if (resultado.data && resultado.data.requiereNombre) {
                    ayudaNombre.textContent = "Ese nombre no es válido. Revisalo.";
                    validarNombre();
                    return;
                }

                elPanelNombre.classList.add("oculto");
                var conectado = manejarRespuestaConexion(resultado);
                if (!conectado) {
                    validarFormulario();
                    btnReconectar.disabled = false;
                }
            })
            .catch(function () {
                ayudaNombre.textContent = "No se pudo conectar. Intentá de nuevo.";
                validarNombre();
            });
    });

    elFormRegistro.addEventListener("submit", function (event) {
        event.preventDefault();
        if (btnRegistrar.disabled) {
            return;
        }

        btnRegistrar.disabled = true;
        mostrarMensaje("Verificando...", "");

        ultimoPayloadRegistro = Object.assign(
            {
                cedula: inputNacionalidad.value + "-" + inputCedula.value,
                telefono: inputTelefono.value,
                clientMac: clientMac,
            },
            // Sólo viaja cuando corresponde. Para V y E el nombre lo resuelve el
            // registro civil, y mandar uno escrito a mano lo pisaría.
            pideNombreDeEntidad() ? { nombre: inputNombreEntidad.value.trim() } : {},
            unifiExtras
        );
        endpointConNombre = "/api/portal/register";

        autorizar(ultimoPayloadRegistro, "/api/portal/register")
            .then(function (resultado) {
                // El servidor pide el nombre: no es un error, es un paso más.
                if (resultado.data && resultado.data.requiereNombre) {
                    abrirPedidoDeNombre();
                    return;
                }
                var conectado = manejarRespuestaConexion(resultado);
                if (!conectado) {
                    validarFormulario();
                }
            })
            .catch(function () {
                mostrarMensaje("No se pudo conectar con el servidor. Intentá de nuevo.", "error");
                validarFormulario();
            });
    });

    alTocar(btnReconectar, function () {
        btnReconectar.disabled = true;
        mostrarMensaje("Verificando...", "");

        // Lo pidió una persona, no el lazo: se le devuelve el presupuesto
        // entero. El freno existe para que el portal no dé vueltas solo, no
        // para castigar a quien está esperando.
        reiniciarSello();

        var payload = Object.assign({ clientMac: clientMac }, unifiExtras);

        autorizar(payload, "/api/portal/reconnect")
            .then(function (resultado) {
                // A quien tiene pendiente escribir su nombre, la reconexión
                // también se lo pide: misma ventana, y "Listo" reenvía acá.
                if (resultado.data && resultado.data.requiereNombre) {
                    ultimoPayloadRegistro = payload;
                    endpointConNombre = "/api/portal/reconnect";
                    abrirPedidoDeNombre();
                    return;
                }
                var conectado = manejarRespuestaConexion(resultado);
                if (!conectado) {
                    btnReconectar.disabled = false;
                }
            })
            .catch(function () {
                mostrarMensaje("No se pudo conectar con el servidor. Intentá de nuevo.", "error");
                btnReconectar.disabled = false;
            });
    });

    function iniciarCuentaRegresivaCooldown(segundosIniciales) {
        var restante = segundosIniciales;
        elCooldownSegundos.textContent = String(restante);

        var intervalo = setInterval(function () {
            restante -= 1;
            if (restante <= 0) {
                clearInterval(intervalo);
                verificarEstado(true);
                return;
            }
            elCooldownSegundos.textContent = String(restante);
        }, 1000);
    }

    // `mostrarCargando` sólo se usa cuando la persona ya está mirando otra
    // pantalla y hay que avisarle que se está consultando de nuevo (al terminar
    // la cuenta regresiva del cooldown).
    //
    // En la primera carga NO se usa a propósito. Medido el 07-09-2026 sobre el
    // tráfico real: siete de ocho teléfonos consultaron /check al segundo de
    // recibir el HTML, pero un iPhone tardó QUINCE segundos —el WebView de iOS
    // no ejecuta el script hasta que presenta la ventanita— y durante esos
    // quince segundos la tarjeta mostraba "Verificando tu conexión..." y nada
    // más, porque los siete paneles arrancaban ocultos. El servidor había
    // contestado en cuatro milisegundos.
    //
    // Ahora el formulario viene visible en el HTML y esta función sólo lo
    // reemplaza si la respuesta dice otra cosa. Aunque el script arranque tarde,
    // la persona ve el formulario apenas se abre la ventanita.
    function verificarEstado(mostrarCargando) {
        if (mostrarCargando) {
            ocultarTodosLosPaneles();
            elCargando.classList.remove("oculto");
        }

        fetch("/api/portal/check?mac=" + encodeURIComponent(clientMac))
            .then(function (res) {
                return res.json();
            })
            .then(function (data) {
                ocultarTodosLosPaneles();

                if (data.estado === "bloqueado") {
                    elPanelBloqueado.classList.remove("oculto");
                    return;
                }

                if (data.estado === "activo") {
                    // ANTES: esta rama escribía "Ya estás conectado.
                    // Navegando..." y hacía return. No redirigía, no sondeaba y
                    // no mostraba ningún panel —ocultarTodosLosPaneles() ya
                    // había apagado los siete— así que la tarjeta quedaba con el
                    // logo, el título y un renglón verde, para siempre. La
                    // palabra "Navegando" era literalmente mentira: no había
                    // ninguna navegación programada. Esa pantalla es la que se
                    // reportó como "no se cierra".
                    //
                    // Se llega acá por tres caminos: la ventanita de iOS que
                    // recarga el portal, el techo de veinte segundos que
                    // redirige y termina interceptado de nuevo, y el caso feo:
                    // que el registro haya guardado la sesión pero UniFi no haya
                    // autorizado (portal.routes.ts crea la sesión ANTES de
                    // autorizar y no la deshace si falla). En los dos primeros la
                    // persona ya tiene internet y sólo falta soltarla; en el
                    // tercero no lo tiene y hay que darle cómo reintentar.
                    mostrarMensaje("", "");
                    elPanelConectado.classList.remove("oculto");

                    // Sin mínimo: esta persona ya vio el "¡Listo!" en la carga
                    // anterior, no hace falta volver a mostrárselo.
                    salirCuandoElApDejePasar(unifiExtras.redirectUrl, 0, function () {
                        // El AP no confirmó en veinte segundos. Redirigir sería
                        // volver a caer acá dentro de otros veinte. En vez de
                        // eso se ofrece el botón que vuelve a pedirle la
                        // autorización a UniFi, que es la única salida real para
                        // quien quedó registrado sin acceso.
                        ocultarTodosLosPaneles();
                        elPanelConocido.classList.remove("oculto");
                        mostrarMensaje(
                            "Tu registro está hecho, pero la red todavía no te deja pasar. " +
                                "Tocá el botón para reintentar.",
                            "error"
                        );
                    });
                    return;
                }

                if (data.estado === "cooldown") {
                    elPanelCooldown.classList.remove("oculto");
                    iniciarCuentaRegresivaCooldown(data.segundosRestantesCooldown || 5);
                    return;
                }

                if (data.estado === "conocido") {
                    elPanelConocido.classList.remove("oculto");
                    return;
                }

                elFormRegistro.classList.remove("oculto");
                validarFormulario();
            })
            .catch(function () {
                ocultarTodosLosPaneles();
                elFormRegistro.classList.remove("oculto");
                validarFormulario();
            });
    }

    // Última red de seguridad: aunque algo de arriba haya fallado, el invitado
    // tiene que ver ALGO. Sin esto, cualquier error dejaba la tarjeta en
    // blanco, que es lo peor posible: no se puede registrar y tampoco sabe por
    // qué.
    try {
        verificarEstado();
    } catch (e) {
        ocultarTodosLosPaneles();
        if (elFormRegistro) elFormRegistro.classList.remove("oculto");
    }
})();
