/* EvakuaPE · Service Worker: la aplicación carga y funciona sin conexión (offline-first). */
const VERSION = 'evakuape-v11';
const SHELL = [
  './', 'index.html', 'styles.css', 'main.js', 'distritos.js', 'manifest.webmanifest',
  'iconos/logo_evakuaPE.svg', 'iconos/facebook.svg', 'iconos/instagram.svg', 'iconos/twiter.svg', 'iconos/youtube.svg',
  'iconos/icon-192.png', 'iconos/icon-512.png',
  'imagenes/imagen_bienvenida.jpg', 'imagenes/imagen_casa_demo.jpg', 'imagenes/imagen_grieta_demo.jpg',
  'imagenes/imagen_columnas.jpg', 'imagenes/imagen_grietaX.jpg', 'imagenes/imagen_moneda.jpg', 'imagenes/imagen_tarrajeo.jpg'
];
const LIBS = ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];
const TILE_HOSTS = ['tile.openstreetmap.org', 'server.arcgisonline.com'];
const API_HOSTS = ['nominatim.openstreetmap.org', 'router.project-osrm.org'];
const MAX_TILES = 400;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(SHELL);
    // Librerías externas: si falla alguna (sin red al instalar) se cacheará al usarse
    await Promise.all(LIBS.map(u => fetch(new Request(u, { mode: 'cors' })).then(r => r.ok && cache.put(u, r)).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== VERSION && k !== VERSION + '-tiles').map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function trimTiles(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES).map(k => cache.delete(k)));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Servicios de búsqueda y rutas: siempre en red (la app tiene respaldo si fallan)
  if (API_HOSTS.includes(url.hostname)) return;

  // Mapas: se usa lo guardado y se actualiza en segundo plano
  if (TILE_HOSTS.some(h => url.hostname.endsWith(h))) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION + '-tiles');
      const hit = await cache.match(req);
      const net = fetch(req).then(r => { if (r && (r.ok || r.type === 'opaque')) { cache.put(req, r.clone()).then(() => trimTiles(cache)); } return r; }).catch(() => hit);
      return hit || net;
    })());
    return;
  }

  // Navegación: devuelve la página guardada si no hay red
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match('index.html')));
    return;
  }

  // Recursos propios y librerías: primero lo guardado; si no está, red y se guarda
  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) {
      if (url.origin === location.origin) fetch(req).then(r => r.ok && caches.open(VERSION).then(c => c.put(req, r))).catch(() => {});
      return hit;
    }
    try {
      const res = await fetch(req);
      if (res && res.ok && (url.origin === location.origin || LIBS.includes(req.url) || url.hostname.includes('fonts.g'))) {
        const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy));
      }
      return res;
    } catch (err) {
      return new Response('', { status: 504, statusText: 'Sin conexión' });
    }
  })());
});
