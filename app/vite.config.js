import { createHash } from "node:crypto";
import { defineConfig } from "vite";

function pwaPrecachePlugin() {
  let base = "./";
  return {
    name: "pwa-precache",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((file) => file !== "sw.js").sort();
      const hash = createHash("sha256");
      for (const file of files) {
        const output = bundle[file];
        hash.update(file);
        hash.update(output.type === "chunk" ? output.code : output.source);
      }
      const buildId = hash.digest("hex").slice(0, 16);
      const basePath = base.endsWith("/") ? base : `${base}/`;
      const publicFiles = [
        "manifest.webmanifest",
        "icons/cube.svg",
        "icons/icon-192.png",
        "icons/icon-512.png",
        "icons/icon-maskable-192.png",
        "icons/icon-maskable-512.png",
      ];
      const precache = [...new Set([
        base,
        ...files.map((file) => `${basePath}${file}`),
        ...publicFiles.map((file) => `${basePath}${file}`),
      ])];
      const source = `const CACHE_PREFIX = "cube-algorithm-";
const CACHE_NAME = CACHE_PREFIX + ${JSON.stringify(buildId)};
const BASE_INDEX = ${JSON.stringify(`${basePath}index.html`)};
const PRECACHE_URLS = ${JSON.stringify(precache)};

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)),
  )));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const scope = new URL(self.registration.scope);
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (request.mode === "navigate") {
      return (await cache.match(request, { ignoreSearch: true }))
        ?? (await cache.match(BASE_INDEX))
        ?? fetch(request);
    }
    const cached = await cache.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") await cache.put(request, response.clone());
      return response;
    } catch {
      return (await cache.match(request)) ?? Response.error();
    }
  })());
});
`;
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "./",
  resolve: { dedupe: ["cubing"] },
  server: { port: 5174, strictPort: true },
  plugins: [pwaPrecachePlugin()],
});
