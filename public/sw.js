/* KPESLO Web Push service worker. Keep this file dependency-free. */

const PUSH_DB_NAME = 'beseda-push';
const PUSH_DB_VERSION = 1;
const PUSH_STORE = 'config';
const PUSH_CONFIG_KEY = 'device';

function openPushDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PUSH_DB_NAME, PUSH_DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(PUSH_STORE)) {
        request.result.createObjectStore(PUSH_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readPushConfig() {
  const db = await openPushDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(PUSH_STORE, 'readonly')
      .objectStore(PUSH_STORE)
      .get(PUSH_CONFIG_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function writePushConfig(config) {
  const db = await openPushDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(PUSH_STORE, 'readwrite')
      .objectStore(PUSH_STORE)
      .put(config, PUSH_CONFIG_KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function clearPushConfig() {
  const db = await openPushDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(PUSH_STORE, 'readwrite')
      .objectStore(PUSH_STORE)
      .delete(PUSH_CONFIG_KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function vapidKeyToBytes(value) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

async function refreshRotatedSubscription(oldSubscription) {
  const config = await readPushConfig();
  if (!config?.apiUrl || !config?.vapidPublicKey || !config?.syncToken) {
    return false;
  }

  const registration = self.registration;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: vapidKeyToBytes(config.vapidPublicKey),
    });
  }

  const response = await fetch(`${config.apiUrl}/api/push/subscription/refresh/`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sync_token: config.syncToken,
      old_endpoint: oldSubscription?.endpoint || config.endpoint || '',
      subscription: subscription.toJSON(),
    }),
  });

  if (!response.ok) {
    return false;
  }

  await writePushConfig({
    ...config,
    endpoint: subscription.endpoint,
  });
  return true;
}

self.addEventListener('message', (event) => {
  const message = event.data || {};
  if (message.type === 'configure_push_sync') {
    event.waitUntil(writePushConfig({
      apiUrl: message.apiUrl,
      vapidPublicKey: message.vapidPublicKey,
      syncToken: message.syncToken,
      endpoint: message.endpoint || '',
    }));
  } else if (message.type === 'clear_push_sync') {
    event.waitUntil(clearPushConfig());
  }
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    refreshRotatedSubscription(event.oldSubscription).catch(async () => {
      const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientsList) {
        client.postMessage({ type: 'push_subscription_refresh_failed' });
      }
      return false;
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try { payload = event.data.json(); } catch { payload = { body: event.data.text() }; }
  }

  const isCall = payload.data?.type === 'incoming_call';
  const options = {
    body: payload.body || 'Новое уведомление',
    icon: new URL('kpeslo-icon.png', self.registration.scope).href,
    badge: new URL('kpeslo-icon.png', self.registration.scope).href,
    tag: payload.tag || (isCall && payload.data?.call_id ? `beseda-call-${payload.data.call_id}` : 'beseda-notification'),
    renotify: Boolean(payload.renotify),
    requireInteraction: isCall,
    silent: false,
    data: payload.data || {},
  };

  if (isCall) {
    options.vibrate = [250, 100, 250, 100, 400];
    options.actions = [
      { action: 'accept', title: 'Принять' },
      { action: 'reject', title: 'Отклонить' },
    ];
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'KPESLO', options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const action = event.action || 'open';
  // Backend notification URLs may be rooted at '/'; keep navigation in this app.
  const scopeUrl = new URL(self.registration.scope);
  const requested = new URL(data.url || scopeUrl.href, scopeUrl);
  const target = new URL(scopeUrl.href);
  target.search = requested.search;
  target.hash = requested.hash;
  let targetUrl = target.href;

  if (data.type === 'incoming_call' && data.call_id) {
    const url = new URL(targetUrl, self.location.origin);
    url.searchParams.set('incoming_call', data.call_id);
    if (action === 'accept' || action === 'reject') {
      url.searchParams.set('call_action', action);
    }
    targetUrl = url.pathname + url.search + url.hash;
  }

  event.waitUntil((async () => {
    const clientsList = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });

    for (const client of clientsList) {
      if (!('focus' in client) || !client.url.startsWith(self.registration.scope)) continue;

      if (data.type === 'incoming_call' && data.call_id && action !== 'open') {
        // Persist the requested action in the URL before relying on the page.
        // postMessage alone can be lost when the browser is waking a suspended
        // tab and the React message listener has not been installed yet.
        let navigated = false;
        if ('navigate' in client) {
          try {
            await client.navigate(targetUrl);
            navigated = true;
          } catch {
            // Older browsers may not support navigation for this client.
          }
        }

        // Keep the message path as a fallback for clients that cannot navigate.
        if (!navigated) {
          client.postMessage({
            type: 'incoming_call_action',
            call_id: data.call_id,
            action,
            call_kind: data.call_kind || null,
            chat_id: data.chat_id || null,
            sender_id: data.sender_id || null,
            sender_username: data.sender_username || '',
          });
        }
      } else if ('navigate' in client) {
        try {
          await client.navigate(targetUrl);
        } catch {
          // Fall back to focusing the already-open application.
        }
      }

      await client.focus();
      return;
    }

    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});
