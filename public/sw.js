/* Ophex service worker — §13 push no celular/desktop.
   Deliberadamente mínimo: trata APENAS 'push' e 'notificationclick'. NÃO
   intercepta 'fetch' (nada de cache de navegação), para não alterar o
   comportamento de rede do app nem servir conteúdo velho. */

self.addEventListener("install", () => {
  // Assume o controle assim que possível, sem esperar recarregar as abas.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_e) {
    data = {};
  }
  const title = data.title || "Ophex";
  const options = {
    body: data.body || "",
    // tag = dedupeKey: um mesmo aviso não empilha notificações no aparelho.
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    data: { url: data.url || "/" },
    icon: "/icon.svg",
    badge: "/icon.svg",
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      // Se já há uma janela do app aberta, foca e navega; senão abre uma nova.
      for (const client of clients) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return undefined;
    }),
  );
});
