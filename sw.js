// 인터넷이 없어도 앱이 열리도록 앱 파일을 보관한다 (기록은 여기에 저장하지 않음)
const CACHE = 'cashbook-v3';
const FILES = ['./', 'index.html', 'style.css', 'holidays.js', 'core.js', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'logo.png', 'piggy.png', 'wallet.png', 'safe.png', 'coin.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('cashbook-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 새 버전이 있으면 받아오고, 연결이 없으면 보관한 파일을 쓴다
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      const saved = await cache.match(e.request, { ignoreSearch: true });
      if (saved) return saved;
      throw err;
    }
  })());
});
