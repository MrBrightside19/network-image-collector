# Network Image Collector

Extensión para **Chrome** y **Firefox** que detecta las imágenes que el navegador **ya recibió**, las lista, permite ver una vista previa y guardarlas **sin volver a pedirlas al servidor**.

Eso evita errores como HTTP 403 en CDNs con protección anti-hotlink: no se genera una petición nueva; se reutiliza el cuerpo original de la respuesta.

Requiere **Chrome 116+** o **Firefox 142+**.

## Cómo funciona

Chrome no entrega el cuerpo de las respuestas a las extensiones Manifest V3 con `webRequest`. Firefox sí puede leerlo. En ambos casos el objetivo es el mismo que **Guardar** desde el preview de Network:

1. **Detección.** Escucha las peticiones de imagen (URL, MIME, tamaño, dominio).
2. **Captura del cuerpo** (sin una petición nueva al origen):
   - **Firefox:** lee el flujo de la respuesta (`filterResponseData`) y lo deja pasar a la página.
   - **Chrome:** en la pestaña activa adjunta un debugger (aviso amarillo) y usa `Network.getResponseBody`.
   - Si **DevTools (F12)** está abierto, captura con `devtools.network` (getContent / HAR).
   - Como respaldo, copia desde el DOM (canvas, `data:` / `blob:`, caché same-origin) cuando no hay CORS de por medio.
3. **Copia local.** Guarda esos bytes en IndexedDB. Preview y descarga salen de ahí.
4. **Vista previa.** El popup no recibe el archivo original (suele ser demasiado grande). El fondo genera un JPEG reducido y lo muestra.
5. **Descarga.** El archivo en Disco es la copia original (JPEG, PNG, WebP, etc.), no una recodificación del preview.

Principio: **capturar una vez, usar muchas veces.**

## Instalación (modo desarrollador)

### Chrome

1. Abre `chrome://extensions`.
2. Activa **Modo de desarrollador**.
3. **Cargar descomprimida** y elige esta carpeta del proyecto (usa `manifest.json`).
4. Acepta los permisos, incluido el de **depuración**.

Cada vez que actualices el código, pulsa **Actualizar** en la tarjeta de la extensión.

### Firefox

Firefox no puede cargar el `manifest.json` de Chrome (`debugger` y `offscreen` no existen allí). Hay que generar una carpeta con el manifiesto de Firefox:

```bash
chmod +x scripts/prepare-firefox.sh
./scripts/prepare-firefox.sh
```

1. Abre `about:debugging#/runtime/this-firefox`.
2. **Cargar complemento temporal**.
3. Elige `dist/firefox/manifest.json`.

Tras cambiar código, vuelve a ejecutar el script y pulsa **Recargar** en about:debugging.

Un complemento temporal se descarga al cerrar Firefox. No se publica en addons.mozilla.org con este flujo.

## Cómo usarla

La extensión arranca **siempre en pausa**. Pulsa **Activar** cuando quieras capturar.

### Chrome (sin DevTools)

1. Pulsa **Activar**.
2. Quédate en la pestaña del sitio. Chrome mostrará: *Network Image Collector comenzó a depurar esta pestaña*. Es normal: solo aplica a esa pestaña.
3. **Recarga el sitio** con el aviso visible.
4. Elige una imagen para verla o descargarla.

**Pausar** detiene la detección y suelta el debugger. Al reiniciar el navegador vuelve a pausarse.

### Firefox

1. Pulsa **Activar**.
2. **Recarga el sitio.** No hay aviso amarillo: Firefox lee el cuerpo de red directamente.
3. Elige una imagen para verla o descargarla.

### Con DevTools abierto (ambos)

Si F12 está abierto **antes** de que carguen las imágenes, la extensión también puede leer el cuerpo desde Network.

### Dónde se guardan los archivos

`Descargas/NetworkImageCollector/`

La columna **Descarga** en la lista muestra `OK`, `ERR` o `—`.

## Funcionalidades

### Lista y detalle

- Listado de imágenes detectadas (nombre, dominio, tipo MIME, tamaño).
- Vista previa al hacer clic, con metadatos: URL, MIME, fecha, método de captura, si hay copia local.
- Miniaturas en la lista cuando ya existe copia local.
- Botón **Descargar imagen** en el panel de preview.

### Filtros y orden

- Búsqueda por URL, nombre, dominio o MIME.
- Filtro con **expresión regular**.
- Filtros por dominio y tipo MIME.
- Agrupar por dominio, pestaña o MIME.
- Ordenar por fecha, nombre, dominio, tamaño o tipo.

### Selección, descarga y sesión

Los botones de la barra inferior están agrupados:

- **Selección:** Todo, visibles, filtradas, invertir; o quitar selección.
- **Descarga:** seleccionadas, visibles o filtradas; exportar JSON / CSV.
- **Sesión:** colecciones, historial y biblioteca. Eliminar quita de la lista (no borra archivos ya bajados a Disco). Limpiar sesión vacía el listado.

### Colecciones e historial

- **Guardar colección:** conserva un conjunto de imágenes para recargarlo después.
- **Historial:** instantáneas de la sesión.
- Gestión desde **Colecciones / historial**.

### Interfaz

- Tema claro / oscuro.
- **Expandir:** abre la misma UI en una pestaña (más espacio).
- Estadísticas: cantidad detectada, copias locales, tamaño estimado, recuento por MIME.
- **Activar / Pausar:** la captura está en pausa por defecto. **Activar** empieza a detectar. Al cerrar el navegador vuelve a pausarse.

## Qué captura (y qué no)

Formatos habituales: PNG, JPEG, WebP, GIF, SVG, AVIF, BMP, ICO.

**Sí**

- Imágenes de `<img>`, CSS, XHR/fetch con MIME `image/*`, cuando el cuerpo se pudo leer de red o del DOM.
- **Firefox:** las peticiones de imagen de las pestañas, con la captura activa, al recargar.
- **Chrome:** la pestaña activa, si el debugger está adjunto **antes** de que carguen (o DevTools abierto desde el inicio).

**No (o de forma limitada)**

- En Chrome, pestañas en segundo plano: el debugger de captura solo sigue la pestaña activa. En Firefox la captura por red no está limitada a una sola pestaña.
- Imágenes ya pintadas **antes** de recargar con la captura activa: no hay cuerpo guardado; recarga la página.
- Canvas contaminado (CDN sin CORS): no se puede leer el `<img>` dibujado; hace falta el cuerpo de red.
- Volver a pedir la URL desde la extensión: se evita a propósito (provoca 403 en muchos CDNs).

## Aviso amarillo (solo Chrome)

Chrome obliga a mostrar que una extensión está depurando la pestaña para poder leer `Network.getResponseBody`. El aviso aparece en **la pestaña que estás usando**. Si abres DevTools, ese debugger tiene prioridad.

Firefox no muestra ese aviso.

## Permisos (por qué se piden)

| Permiso | Uso | Dónde |
| --- | --- | --- |
| `webRequest` / `webNavigation` | Detectar peticiones de imagen y frames | Ambos |
| `webRequestBlocking` / `webRequestFilterResponse` | Leer el cuerpo de red sin una petición nueva | Solo Firefox |
| `debugger` | Leer el cuerpo de red ya recibido (como DevTools) | Solo Chrome |
| `downloads` | Guardar en `Descargas/NetworkImageCollector/` | Ambos |
| `storage` / `unlimitedStorage` | Sesión, colecciones e IndexedDB de copias locales | Ambos |
| `tabs` / `scripting` | Pestaña activa y content script | Ambos |
| `offscreen` | Crear blob URLs (el service worker de Chrome no puede) | Solo Chrome |
| `host_permissions: <all_urls>` | Ver peticiones de cualquier sitio que visites | Ambos |

La extensión no modifica el DOM de las páginas; el content script solo lee imágenes ya renderizadas cuando hace falta.

## Requisitos

- Google Chrome 116+ **o** Firefox 142+
- Cargar la extensión descomprimida (Chrome: esta carpeta; Firefox: `dist/firefox` tras el script)
- Recargar el sitio **después** de instalar o actualizar, y con la captura **Activada**
