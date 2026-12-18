const CACHE = 'we-money-v26';
// Все локальные ресурсы нужны уже при первом запуске без сети. Список проверяет test/cache.test.mjs.
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest',
  'app.js', 'start.js', 'lib/auth.js', 'screens/secureAccounts.js', 'screens/secureShell.js', 'screens/secureFeatures.js', 'screens/secureWallets.js', 'screens/secureWalletBalances.js', 'screens/secureCategories.js', 'screens/secureHistory.js', 'screens/secureBudgets.js', 'screens/secureGoals.js', 'screens/secureSchedules.js', 'screens/securePurchasePlans.js', 'lib/schedule-calendar.js', 'lib/pair-habits.js', 'screens/secureChallenges.js', 'css/secure-accounts.css', 'core.js', 'css/accounts.css',
  'lib/secure-forecast.js', 'screens/secureForecast.js',
  'lib/secure-reports.js', 'screens/secureReports.js', 'screens/secureReportViews.js', 'screens/secureFinancialDate.js',
  'css/add.css', 'css/forecast.css', 'css/home-refresh.css',
  'css/inbox.css', 'css/input.css', 'css/insights.css',
  'css/manage.css', 'css/notify.css', 'css/pair.css',
  'css/plan.css', 'css/play.css', 'css/polish.css',
  'css/refine.css', 'css/redesign.css', 'css/savings.css', 'css/scan.css',
  'css/settings.css', 'css/together.css', 'css/tools.css',
  'css/workspace.css', 'icons.js', 'icons/apple-touch-icon.png',
  'icons/icon-192.png', 'icons/icon-512.png', 'ledger.js',
  'lib/accounts.js', 'lib/analytics.js', 'lib/appearance.js',
  'lib/backup.js', 'lib/badges.js', 'lib/batch.js',
  'lib/confetti.js', 'lib/exporter.js', 'lib/forecast.js',
  'lib/home-blocks.js', 'lib/inbox-ui.js', 'lib/inbox.js',
  'lib/input.js', 'lib/manage.js', 'lib/motion.js',
  'lib/pair.js', 'lib/pin.js', 'lib/plan.js',
  'lib/play-icons.js', 'lib/play.js', 'lib/profile-icons.js',
  'lib/push-core.js', 'lib/push-sql.js', 'lib/push.js',
  'lib/receipt.js', 'lib/recurring.js', 'lib/report.js',
  'lib/savings-icons.js', 'lib/savings.js', 'lib/series.js',
  'lib/sync-core.js', 'lib/sync-sql.js', 'lib/sync.js',
  'lib/together-ui.js', 'lib/together.js', 'lib/tools-ui.js',
  'lib/tools.js', 'lib/ui.js', 'lib/vendor/jsQR.min.js',
  'lib/vendor/onest/Onest.ttf', 'planui.js', 'screens/accounts.js',
  'screens/add.js', 'screens/budgets.js', 'screens/calendar.js',
  'screens/challenges.js', 'screens/data.js', 'screens/date.js',
  'screens/feed.js', 'screens/forecast.js', 'screens/goals.js',
  'screens/historyLog.js', 'screens/home.js', 'screens/imports.js',
  'screens/inbox.js', 'screens/insights.js', 'screens/lock.js',
  'screens/manage.js', 'screens/more.js', 'screens/notifications.js',
  'screens/onboarding.js', 'screens/pair.js', 'screens/profile.js',
  'screens/recurring.js', 'screens/savings.js', 'screens/scan.js',
  'screens/settings.js', 'screens/stats.js', 'screens/sync.js',
  'screens/templates.js', 'screens/wrapped.js', 'store.js',
  'style.css', 'widgets/budgets.js', 'widgets/fairness.js',
  'widgets/goals.js', 'widgets/index.js', 'widgets/insights.js',
  'widgets/quick.js', 'widgets/savings.js', 'widgets/streaks.js',
  'widgets/upcoming.js',
];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS.map((path) => new Request(path, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((k) => /^we-money-v[0-9]+$/.test(k) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const stamp = (r) => (r ? r.headers.get('etag') || r.headers.get('last-modified') || '' : '');
/** Скачивает свежую версию в кэш; если файл приложения изменился, сообщает открытым окнам. */
async function refresh(req, cached, own) {
  const r = await fetch(req, own ? { cache: 'no-cache' } : undefined);
  if (!r || !(r.ok || r.type === 'opaque')) return r;
  const c = await caches.open(CACHE);
  await c.put(req, r.clone());
  if (own && cached && stamp(cached) && stamp(r) && stamp(cached) !== stamp(r)) {
    const list = await self.clients.matchAll({ type: 'window' });
    list.forEach((w) => w.postMessage({ type: 'updated' }));
  }
  return r;
}
// Сначала сохранённая копия (запуск мгновенный и при плохой связи), обновление качается в фоне
// и применяется при следующем открытии. Нет копии — идём в сеть.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url), own = url.origin === self.location.origin;
  // Не сохраняем Android callback в PWA-кэше и не отправляем query при действующем SW.
  if (own && url.pathname === new URL('pilot-auth-confirmed.html', self.registration.scope).pathname) {
    if (url.search) e.respondWith(new Response(null, {status:302, headers: {
      Location:url.origin + url.pathname + '#', 'Referrer-Policy':'no-referrer', 'Cache-Control':'no-store',
    }}));
    return;
  }
  if (!own && !FONT_HOSTS.includes(url.hostname)) return;   // чужие запросы (Supabase) не трогаем
  e.respondWith((async () => {
    // страница с параметрами (?go=…, ?add=…) — та же оболочка
    const cached = await (await caches.open(CACHE)).match(req, { ignoreSearch: req.mode === 'navigate' });
    const fresh = refresh(req, cached, own).catch(() => null);
    if (cached) { e.waitUntil(fresh); return cached; }
    return (await fresh) || Response.error();
  })());
});

// ---------- Push-уведомления ----------
// Сервер присылает JSON {title, body, url, tag}. Тексты общие, без сумм и названий.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  const opts = { body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: d.tag || undefined, data: { url: d.url || './' } };
  e.waitUntil(self.registration.showNotification(d.title || 'Мы', opts));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const c = list.find((x) => x.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ type: 'go', url: target }); return c.focus(); }   // приложение открыто: переходим без перезагрузки
    return self.clients.openWindow(target);
  }));
});
