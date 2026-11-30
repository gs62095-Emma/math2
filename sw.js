// 離線快取：第一次連網開啟後，之後沒有網路也能玩。
const V = 'candy-math2-v6';
const SHELL = ['./', 'index.html', 'config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'pig-yellow.webp', 'pig-pink.webp', 'pig-blue.webp', 'pig-purple.webp', 'pig-green.webp', 'img/a_bow.webp', 'img/a_glasses.webp', 'img/a_hat.webp', 'img/bg_grass.webp', 'img/bg_map.webp', 'img/bg_sky.webp', 'img/bg_tile.webp', 'img/chest_closed.webp', 'img/chest_open.webp', 'img/g_balloon.webp', 'img/g_coin.webp', 'img/g_jelly.webp', 'img/g_mole.webp', 'img/i_addsub.webp', 'img/i_area.webp', 'img/i_capacity.webp', 'img/i_length.webp', 'img/i_mulA.webp', 'img/i_mulB.webp', 'img/i_num.webp', 'img/i_rel.webp', 'img/i_shapes.webp', 'img/i_time.webp', 'img/i_twostep.webp', 'img/kart.webp', 'img/m_cheer.webp', 'img/m_dance.webp', 'img/m_happy.webp', 'img/m_love.webp', 'img/m_run.webp', 'img/m_sleep.webp', 'img/m_surprised.webp', 'img/m_thanks.webp', 'img/bg_road.webp', 'img/bg_road_choc.webp', 'img/bg_road_night.webp', 'img/bg_road_sky.webp'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => null)))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(V).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r && r.ok) c.put(e.request, r.clone()); return r; }).catch(() => null);
    return hit || (await net) || (e.request.mode === 'navigate' ? c.match('index.html') : Response.error());
  }));
});
