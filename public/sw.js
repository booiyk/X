// Network-only shop. Only the offline navigation fallback is generated here.
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (
    event.request.mode === 'navigate' &&
    event.request.method === 'GET' &&
    new URL(event.request.url).origin === self.location.origin
  )
    event.respondWith(
      fetch(event.request).catch(
        () =>
          new Response(
            '<!doctype html><html lang="id"><meta name="viewport" content="width=device-width"><title>Héritiers du Vide</title><h1>Héritiers du Vide</h1><p>Anda sedang offline. Sambungkan kembali untuk memeriksa stok dan pesanan.</p><a href="/">Coba kembali</a></html>',
            { headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' } },
          ),
      ),
    );
});
