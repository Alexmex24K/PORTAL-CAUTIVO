# Audita el portal cautivo en los motores de navegador reales.
#
# WebKit  = el de Safari y el navegador de portal cautivo de iPhone/iPad
# Chromium = el de Chrome, que usa Android
#
# Para cada pantalla y cada tamaño de teléfono comprueba lo que de verdad
# rompe la experiencia: desborde horizontal (obliga a arrastrar de costado),
# contenido más alto que la pantalla, botones demasiado chicos para el dedo, y
# campos con letra menor a 16px, que en iOS hacen que el teléfono haga zoom
# solo al tocarlos y deje la pantalla descuadrada.
import sys
from playwright.sync_api import sync_playwright

URL = "http://192.168.88.254/portal/"

# Tamaños reales, del más chico al más grande. El iPhone SE es el piso: si
# entra ahí, entra en todos.
TELEFONOS = [
    ("iPhone SE",        375, 667, 2.0),
    ("iPhone 13 mini",   360, 780, 3.0),
    ("iPhone 14",        390, 844, 3.0),
    ("iPhone 14 Pro Max",430, 932, 3.0),
    ("Android chico",    360, 640, 2.0),
    ("Android comun",    412, 915, 2.6),
]

# Cada pantalla del portal. Se fuerzan mostrando el panel que corresponde.
PANTALLAS = [
    ("formulario",   "form-registro"),
    ("conectado",    "panel-conectado"),
    ("ya conocido",  "panel-conocido"),
    ("espera",       "panel-cooldown"),
    ("bloqueado",    "panel-bloqueado"),
    ("pide nombre",  "panel-nombre"),
    ("promocion",    "panel-promo"),
]

MOSTRAR = """(id) => {
    ['estado-cargando','form-registro','panel-conocido','panel-cooldown',
     'panel-bloqueado','panel-promo','panel-conectado','panel-nombre']
      .forEach(function (x) {
        var el = document.getElementById(x);
        if (el) el.classList.add('oculto');
      });
    var el = document.getElementById(id);
    if (el) el.classList.remove('oculto');
    // La promo necesita algo que mostrar para ocupar su espacio real.
    if (id === 'panel-promo') {
        var img = document.getElementById('promo-img');
        if (img) { img.classList.remove('oculto'); img.src = '/portal/assets/logo.svg'; }
        var b = document.getElementById('btn-cerrar-promo');
        if (b) b.disabled = false;
    }
}"""

MEDIR = """() => {
    var d = document.documentElement;
    var problemas = [];

    // Desborde horizontal: el usuario tiene que arrastrar de costado.
    if (d.scrollWidth > d.clientWidth + 1) {
        problemas.push('desborde horizontal ' + (d.scrollWidth - d.clientWidth) + 'px');
    }

    // Contenido más alto que la pantalla.
    if (d.scrollHeight > d.clientHeight + 1) {
        problemas.push('no entra a lo alto, sobran ' + (d.scrollHeight - d.clientHeight) + 'px');
    }

    // Botones y campos: area tactil y tamaño de letra.
    var tocables = document.querySelectorAll('button:not(.oculto), input, select');
    for (var i = 0; i < tocables.length; i++) {
        var el = tocables[i];
        var r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        var nombre = el.id || el.tagName.toLowerCase();
        if (r.height < 44) {
            problemas.push(nombre + ': alto ' + Math.round(r.height) + 'px (minimo comodo 44)');
        }
        var fs = parseFloat(getComputedStyle(el).fontSize);
        if ((el.tagName === 'INPUT' || el.tagName === 'SELECT') && fs < 16) {
            problemas.push(nombre + ': letra ' + fs + 'px, iOS hara zoom al tocarlo');
        }
        // Elemento que se sale por los costados.
        if (r.left < -1 || r.right > d.clientWidth + 1) {
            problemas.push(nombre + ': se sale del ancho');
        }
    }
    return problemas;
}"""


def main():
    total = 0
    with sync_playwright() as p:
        for motor_nombre, motor in [("WebKit/iPhone", p.webkit), ("Chromium/Android", p.chromium)]:
            navegador = motor.launch()
            print("")
            print("=" * 62)
            print("  " + motor_nombre)
            print("=" * 62)
            for tel, ancho, alto, dpr in TELEFONOS:
                ctx = navegador.new_context(
                    viewport={"width": ancho, "height": alto},
                    device_scale_factor=dpr,
                    is_mobile=True,
                    has_touch=True,
                )
                pg = ctx.new_page()
                try:
                    pg.goto(URL, wait_until="networkidle", timeout=20000)
                except Exception as e:
                    print("  %-18s NO CARGO: %s" % (tel, str(e)[:50]))
                    ctx.close()
                    continue

                fallos_tel = []
                for etiqueta, panel_id in PANTALLAS:
                    pg.evaluate(MOSTRAR, panel_id)
                    pg.wait_for_timeout(120)
                    for pr in pg.evaluate(MEDIR):
                        fallos_tel.append("%-13s %s" % (etiqueta, pr))

                if fallos_tel:
                    print("")
                    print("  %s  (%dx%d)" % (tel, ancho, alto))
                    vistos = set()
                    for f in fallos_tel:
                        if f not in vistos:
                            vistos.add(f)
                            print("      " + f)
                            total += 1
                else:
                    print("  %-18s (%dx%d)  sin problemas" % (tel, ancho, alto))
                ctx.close()
            navegador.close()
    print("")
    print("  TOTAL DE PROBLEMAS DISTINTOS: %d" % total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
