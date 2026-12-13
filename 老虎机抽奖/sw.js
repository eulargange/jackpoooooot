// 标定你的幸运 - 离线缓存 Service Worker
const CACHE_NAME = 'lottery-v5.0.0';
const ASSETS = [
    './',
    './index.html',
    './style.css',
    './studio.css',
    './director.js',
    './show_client.js',
    './souvenir.js',
    './stage.html',
    './audio_engine.js',
    './script.js',
    './api_client.js',
    './confetti.browser.min.js',
    './prizes.json',
    './manifest.webmanifest',
    './wav/中奖音效.mp3',
    './wav/抽奖转盘声.mp3',
    './wav/拉杆声.mp3',
    './wav/回弹声.mp3',
    './vendor/xlsx.full.min.js'
];
self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(ASSETS.map(asset=>new Request(asset,{cache:'reload'})));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k.startsWith('lottery-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

async function refresh(cache, request) {
    const response = await fetch(request);
    if (response.status === 200 && (response.type === 'basic' || response.type === 'cors')) {
        try {
            const key = new URL(request.url);
            if (key.pathname.endsWith('/prizes.json')) key.search = '';
            await cache.put(key.href, response.clone());
        } catch {
            // A cache write failure does not invalidate the network response.
        }
    }
    return response;
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    const { origin, pathname } = new URL(request.url);
    if (pathname.includes('/api/') || request.method !== 'GET' || origin !== self.location.origin) return;

    const cache = caches.open(CACHE_NAME);
    if (!ASSETS.some(asset=>new URL(asset,self.registration.scope).pathname===pathname)) return;
    if (pathname.endsWith('/prizes.json') || /\.(html|css|js)$/.test(pathname) || pathname.endsWith('/')) {
        event.respondWith((async () => {
            const localCache = await cache;
            let response;
            try {
                response = await refresh(localCache, request);
                if (response.ok) return response;
            } catch {
                // Continue with the cached prize configuration while offline.
            }
            return (await localCache.match(request, { ignoreSearch: true })) || response || Response.error();
        })());
        return;
    }

    const cached = cache.then(localCache => localCache.match(request));
    const network = cache.then(localCache => refresh(localCache, request)).catch(() => Response.error());
    event.waitUntil(network);
    event.respondWith(cached.then(response => response || network));
});
