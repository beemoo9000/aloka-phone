// Lets the page open at once, also without a connection. The notes are not kept here but by app.js.
const files = ["./", "style.css", "config.js", "notes.js", "drive.js", "app.js", "icon.png"], name = "aloka-page";
const addresses = files.map(f => new URL(f, self.location).href);

self.addEventListener("install", e => e.waitUntil(caches.open(name).then(c => c.addAll(files.map(f => new Request(f, { cache: "no-cache" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const address = e.request.url.split(/[?#]/)[0];
  if (e.request.method !== "GET" || !addresses.includes(address)) return;
  e.respondWith(caches.match(address).then(kept => {
    // A changed page is fetched meanwhile and shows the next time, so a bad connection never holds it up.
    const newest = fetch(address, { cache: "no-cache" }).then(async answer => {
      if (answer.ok) await (await caches.open(name)).put(address, answer.clone());
      return answer;
    });
    if (!kept) return newest;
    e.waitUntil(newest.catch(() => { /* no connection */ }));
    return kept;
  }));
});
