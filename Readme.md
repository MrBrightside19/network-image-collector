# Network Image Collector

Extensión de Chrome que detecta las imágenes que el navegador **ya recibió** (como el panel Network de DevTools), las lista, permite ver una vista previa y guardarlas **sin volver a pedirlas al servidor**.

Eso evita errores como HTTP 403 en CDNs con protección anti-hotlink: no se genera una petición nueva; se reutiliza el cuerpo original de la respuesta.

Requiere **Chrome 116** o superior.

## Cómo funciona

Chrome no expone el cuerpo de las respuestas a las extensiones Manifest V3 con `webRequest`. Esta extensión replica lo que hace DevTools al hacer clic en una petición de imagen y usar **Guardar** desde el preview:

1. **Detección.** Escucha las peticiones de imagen de la pestaña (URL, MIME, tamaño, dominio).
2. **Captura del cuerpo.** Lee los bytes que el navegador ya tiene en memoria:
   - En la **pestaña activa**, se adjunta un debugger (el aviso amarillo de Chrome) y usa `Network.getResponseBody`, el mismo mecanismo que Network.
   - Si **DevTools (F12)** está abierto, captura con `chrome.devtools.network` (getContent / HAR).
   - Como respaldo, intenta copiar desde el DOM (canvas, `data:` / `blob:`, caché same-origin) cuando no hay CORS de por medio.
3. **Copia local.** Guarda esos bytes en IndexedDB. Preview y descarga salen de ahí.
4. **Vista previa.** El popup no recibe el archivo original (suele ser demasiado grande). El service worker genera un JPEG reducido y lo muestra.
5. **Descarga.** El archivo que se guarda en Disco es la copia original (JPEG, PNG, WebP, etc.), no una recodificación del preview.

Principio: **capturar una vez, usar muchas veces.** Si el navegador ya tiene la imagen, no se vuelve a descargar del origen.

## Instalación (modo desarrollador)

1. Abre `chrome://extensions`.
2. Activa **Modo de desarrollador**.
3. **Cargar descomprimida** y elige esta carpeta del proyecto.
4. Acepta los permisos, incluido el de **depuración** (necesario para leer el cuerpo de red).

Cada vez que actualices el código, pulsa **Actualizar** en la tarjeta de la extensión.

## Cómo usarla

### Sin DevTools

1. Quédate en la pestaña del sitio. Chrome mostrará un aviso: *Network Image Collector comenzó a depurar esta pestaña*. Es normal: solo aplica a esa pestaña, no a todo el navegador.
2. **Recarga el sitio** con el aviso visible, para que las imágenes se capturen al cargar.
3. Abre la extensión (icono en la barra) y elige una imagen para verla o descargarla.

### Con DevTools abierto

Si F12 está abierto **antes** de que carguen las imágenes, la extensión lee el cuerpo desde Network (como el preview de DevTools). En ese caso Chrome no deja adjuntar otro debugger; la captura pasa por el panel de desarrollador.

No hace falta abrir DevTools si ya recargaste con el aviso amarillo visible.

### Dónde se guardan los archivos

Las descargas van a:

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

### Selección y acciones masivas

- Seleccionar todo, visibles, filtradas; invertir; deseleccionar.
- Descargar seleccionadas, visibles o filtradas.
- Exportar a **JSON** o **CSV**.
- Eliminar de la sesión (no borra archivos ya bajados a Disco).
- Limpiar sesión.

### Colecciones e historial

- **Guardar colección:** conserva un conjunto de imágenes para recargarlo después.
- **Historial:** instantáneas de la sesión.
- Gestión desde **Colecciones / historial**.

### Interfaz

- Tema claro / oscuro.
- **Expandir:** abre la misma UI en una pestaña (más espacio).
- Estadísticas: cantidad detectada, copias locales, tamaño estimado, recuento por MIME.

## Qué captura (y qué no)

Formatos habituales: PNG, JPEG, WebP, GIF, SVG, AVIF, BMP, ICO.

**Sí**

- Imágenes de `<img>`, CSS, XHR/fetch con MIME `image/*`, cuando el cuerpo se pudo leer de red o del DOM.
- La pestaña activa, si el debugger está adjunto **antes** de que carguen (o DevTools abierto desde el inicio).

**No (o de forma limitada)**

- Pestañas en segundo plano: el debugger de captura solo sigue la pestaña activa.
- Imágenes ya pintadas **antes** de recargar con la extensión activa: no hay cuerpo guardado; recarga la página.
- Canvas contaminado (CDN sin CORS): no se puede leer el `<img>` dibujado; hace falta el cuerpo de red.
- Volver a pedir la URL desde la extensión: se evita a propósito (provoca 403 en muchos CDNs).

## Aviso amarillo de Chrome

Chrome obliga a mostrar que una extensión está depurando la pestaña para poder leer `Network.getResponseBody`. Sin eso no hay equivalente a “Guardar” desde el preview de Network.

El aviso aparece en **la pestaña que estás usando**, no en todo el navegador. Si abres DevTools, ese debugger tiene prioridad y la extensión usa Network en su lugar.

## Permisos (por qué se piden)

| Permiso | Uso |
| --- | --- |
| `webRequest` / `webNavigation` | Detectar peticiones de imagen y frames |
| `debugger` | Leer el cuerpo de red ya recibido (como DevTools) |
| `downloads` | Guardar en `Descargas/NetworkImageCollector/` |
| `storage` / `unlimitedStorage` | Sesión, colecciones e IndexedDB de copias locales |
| `tabs` / `scripting` | Pestaña activa y content script |
| `offscreen` | Crear blob URLs (el service worker no puede) |
| `host_permissions: <all_urls>` | Ver peticiones de cualquier sitio que visites |

La extensión no modifica el DOM de las páginas; el content script solo lee imágenes ya renderizadas cuando hace falta.

## Requisitos

- Google Chrome 116+
- Cargar la carpeta del proyecto como extensión descomprimida
- Recargar el sitio **después** de instalar o actualizar la extensión
