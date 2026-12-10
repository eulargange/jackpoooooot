// 标定你的幸运 - 离线缓存 Service Worker
const CACHE_NAME = 'lottery-v2.1';
const ASSETS = [
    './',
    './index.html',
    './style.css',
    './script.js',
    './api_client.js',
    './confetti.browser.min.js',
    './prizes.json',
    './manifest.webmanifest',
    './wav/中奖音效.mp3',
    './wav/抽奖转盘声.mp3',
    './wav/拉杆声.mp3',
    './wav/回弹声.mp3',
    // XLSX 从 CDN 缓存
    'https://cdn.sheetjs.com/xlsx-0.20.1/package/dist/xlsx.full.min.js'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS).catch(() => {
            // 忽略单个资源失败（如 404）
            return cache.addAll(ASSETS.filter(a => !a.startsWith('http')));
        }))
    );
    self.skipWaiting();
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k.startsWith('lottery-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
        )
    );
    self.clients.claim();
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
    const { pathname } = new URL(request.url);
    if (pathname.includes('/api/') || request.method !== 'GET') return;

    const cache = caches.open(CACHE_NAME);
    if (pathname.endsWith('/prizes.json')) {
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
