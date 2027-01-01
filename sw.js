/* App-shell cache. CRM/API reads stay network-first and are not stored. */
var CACHE = 'zohar-shell-v33';
var SHELL = [
  '/',
  '/index.html',
  '/data.js',
  '/campaign-costs.js',
  '/hebrew.js',
  '/biometric.js',
  '/assistant.js',
  '/manifest.json',
  '/favicon.ico',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/images/meron-courtyard.jpg',
  '/images/zohar-logo.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return cache.addAll(SHELL);
  }).then(function () {
    return self.skipWaiting();
  }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key !== CACHE; }).map(function (key) {
      return caches.delete(key);
    }));
  }).then(function () {
    return self.clients.claim();
  }));
});

function isDataRequest(url) {
  var host = url.hostname;
  if (host === 'supabase.co' || host.endsWith('.supabase.co') || host.endsWith('.supabase.in')) return true;
  if (url.origin === self.location.origin) {
    return url.pathname.indexOf('/rest/') === 0 || url.pathname.indexOf('/auth/') === 0 || url.pathname.indexOf('/api/') === 0;
  }
  return false;
}

function networkOnly(request) {
  return fetch(request);
}

function networkFirstShell(request) {
  return caches.open(CACHE).then(function (cache) {
    return fetch(request).then(function (response) {
      if (response && response.ok) cache.put(request, response.clone());
      return response;
    }).catch(function () {
      return cache.match(request).then(function (cached) {
        return cached || cache.match('/index.html') || cache.match('/');
      }).then(function (cached) {
        if (cached) return cached;
        return Promise.reject(new Error('offline'));
      });
    });
  });
}

function cacheFirst(request) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(request).then(function (cached) {
      if (cached) return cached;
      return fetch(request).then(function (response) {
        if (response && response.ok) cache.put(request, response.clone());
        return response;
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (isDataRequest(url)) {
    event.respondWith(networkOnly(event.request));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== 'GET') return;
  if (url.pathname === '/sw.js') return;
  if (url.pathname.indexOf('/.well-known/') === 0) return;
  if (url.pathname === '/privacy.html' || url.pathname === '/privacy') return;
  if (url.pathname === '/data.js' || url.pathname === '/campaign-costs.js' || url.pathname === '/hebrew.js' || url.pathname === '/biometric.js' || url.pathname === '/assistant.js' || event.request.mode === 'navigate') {
    event.respondWith(networkFirstShell(event.request));
    return;
  }
  event.respondWith(cacheFirst(event.request));
});

function pushPayload(event) {
  var fallback = { title: 'ליד חדש', body: 'נכנס ליד חדש למערכת', url: '/#leads' };
  if (!event.data) return fallback;
  try {
    var data = event.data.json();
    return {
      title: data.title || fallback.title,
      body: data.body || fallback.body,
      url: data.url || fallback.url,
      leadId: data.leadId || ''
    };
  } catch (err) {
    try {
      fallback.body = event.data.text() || fallback.body;
    } catch (ignore) {}
    return fallback;
  }
}

self.addEventListener('push', function (event) {
  var payload = pushPayload(event);
  var target = payload.url || (payload.leadId ? '/#lead=' + payload.leadId : '/#leads');
  event.waitUntil(self.registration.showNotification(payload.title, {
    body: payload.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    lang: 'he',
    dir: 'rtl',
    tag: payload.leadId ? 'zohar-lead-' + payload.leadId : 'zohar-lead',
    renotify: true,
    data: { url: target, leadId: payload.leadId || '' }
  }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data || {};
  var leadId = data.leadId || '';
  var target = data.url || (leadId ? '/#lead=' + leadId : '/#leads');
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
    for (var i = 0; i < clients.length; i++) {
      var client = clients[i];
      if (client.url && 'focus' in client) {
        client.postMessage({ type: 'zohar-open-lead', leadId: leadId, url: target });
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(target);
  }));
});

self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
    clients.forEach(function (client) {
      client.postMessage({ type: 'zohar-push-resubscribe' });
    });
  }));
});
