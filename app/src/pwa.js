export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  const baseUrl = new URL(import.meta.env.BASE_URL, document.baseURI);
  navigator.serviceWorker.register(new URL("sw.js", baseUrl), { scope: baseUrl.pathname }).catch(() => {});
}
