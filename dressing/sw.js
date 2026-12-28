// Mon dressing : fonctionne hors connexion ; prend la dernière version dès qu'il y a du réseau.
const SHELL = 'md-1', LIBS = 'md-libs-2';
const FILES = ['./', 'index.html', 'local.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(u => new Request(u, {cache: 'reload'}))))); });
// Ne touche qu'à ses propres caches : Mova partage la même adresse.
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('md-') && x !== SHELL && x !== LIBS).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || !u.protocol.startsWith('http')) return;
  if (u.origin === location.origin) {
    e.respondWith(caches.open(SHELL).then(c => fetch(r, {cache: 'no-cache'}).then(x => { if (x.ok) c.put(r, x.clone()); return x; })
      .catch(async () => await c.match(r, {ignoreSearch: true}) || (r.mode === 'navigate' ? c.match('index.html') : Response.error()))));
  } else if (['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'storage.googleapis.com'].includes(u.hostname)) {
    e.respondWith(caches.open(LIBS).then(async c => await c.match(r) || fetch(r).then(x => { if (x.ok) c.put(r, x.clone()); return x; })));
  }
});
