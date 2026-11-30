// 離線快取：第一次連網開啟後，之後沒有網路也能玩。
const PREFIX = 'candy-math2-';
const V = PREFIX + 'v8-' + self.registration.scope;
const SHELL = ['./', 'index.html', 'config.js', 'bank.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'pig-yellow.webp', 'pig-pink.webp', 'pig-blue.webp', 'pig-purple.webp', 'pig-green.webp', 'img/a_bow.webp', 'img/a_glasses.webp', 'img/a_hat.webp', 'img/bg_grass.webp', 'img/bg_map.webp', 'img/bg_sky.webp', 'img/bg_tile.webp', 'img/chest_closed.webp', 'img/chest_open.webp', 'img/g_balloon.webp', 'img/g_coin.webp', 'img/g_jelly.webp', 'img/g_mole.webp', 'img/i_addsub.webp', 'img/i_area.webp', 'img/i_capacity.webp', 'img/i_length.webp', 'img/i_mulA.webp', 'img/i_mulB.webp', 'img/i_num.webp', 'img/i_rel.webp', 'img/i_shapes.webp', 'img/i_time.webp', 'img/i_twostep.webp', 'img/kart.webp', 'img/m_cheer.webp', 'img/m_dance.webp', 'img/m_happy.webp', 'img/m_love.webp', 'img/m_run.webp', 'img/m_sleep.webp', 'img/m_surprised.webp', 'img/m_thanks.webp', 'img/bg_road.webp', 'img/bg_road_choc.webp', 'img/bg_road_night.webp', 'img/bg_road_sky.webp'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V)
    .then(c => c.addAll(SHELL.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(k => k !== V && k.startsWith(PREFIX) && k.endsWith('-' + self.registration.scope))
    .map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  url.search = '';
  const path = url.href.slice(self.registration.scope.length);
  const navigation = e.request.mode === 'navigate';
  if (!navigation && !SHELL.includes(path)) return;
  e.respondWith((async () => {
    const cache = await caches.open(V);
    if (navigation || path === 'config.js' || path === 'manifest.webmanifest') {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch(e.request, { cache: 'no-cache', signal: controller.signal });
        if (response.ok) {
          await cache.put(url.href, response.clone());
          return response;
        }
        return (await cache.match(url.href)) || response;
      } catch (err) {
        return (await cache.match(url.href)) || (navigation && (!path || path === 'index.html') && await cache.match(new URL('index.html', self.registration.scope))) || Response.error();
      } finally {
        clearTimeout(timeout);
      }
    }
    return (await cache.match(url.href)) || fetch(e.request);
  })());
});
