// 标定你的幸运 - 离线缓存 Service Worker
const CACHE_NAME = 'lottery-v1';
const ASSETS = [
    './',
    './index.html',
    './style.css',
    './script.js',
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
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    e.respondWith(
        caches.match(req).then((cached) => {
            const fetchPromise = fetch(req)
                .then((res) => {
                    // 只缓存成功响应
                    if (res && res.status === 200 && (res.type === 'basic' || res.type === 'cors')) {
                        const clone = res.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
                    }
                    return res;
                })
                .catch(() => cached);
            return cached || fetchPromise;
        })
    );
});
