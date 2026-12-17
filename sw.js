"use strict";
/* 인터넷이 끊겨도 앱이 열리도록 프로그램 파일만 보관한다. 기록은 여기 들어오지 않는다. 파일을 고치면 번호를 올린다. */
const V = "toner-1", FILES = ["./", "index.html", "xlsx.js", "store.js", "app.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(f => new Request(f, {cache: "reload"}))))));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("toner-") && x !== V).map(x => caches.delete(x))))));
self.addEventListener("fetch", e => { if (e.request.method === "GET" && new URL(e.request.url).origin === location.origin) e.respondWith(caches.match(e.request, {ignoreSearch: true, cacheName: V}).then(r => r || fetch(e.request))); });
