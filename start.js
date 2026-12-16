const query = new URLSearchParams(location.search);
// Подтверждение почты завершается входом с паролем. Токены из редиректа не используются.
if (/^#(?:access_token|error|error_code)=/.test(location.hash))
  history.replaceState(null, '', location.pathname + location.search);
const modeKey = 'we-account-mode-v1';
let secure = query.get('go') === 'secureAccounts';
try {
  if (query.get('legacy') === '1') {
    localStorage.removeItem(modeKey);
    secure = false;
  } else if (secure) localStorage.setItem(modeKey, '1');
  else secure = localStorage.getItem(modeKey) === '1';
} catch { /* Явная ссылка работает и без доступа к локальному хранилищу. */ }

if (secure) {
  const view = document.getElementById('view');
  document.getElementById('tabs').hidden = true;
  try {
    const [{createAuthClient}, {renderSecure}] = await Promise.all([
      import('./lib/auth.js'), import('./screens/secureAccounts.js'),
    ]);
    const confirmationUrl = new URL('?go=secureAccounts',location.href).href;
    await renderSecure(view,createAuthClient(localStorage,sessionStorage,window.fetch.bind(window),confirmationUrl));
  } catch {
    const title = document.createElement('h1');
    title.textContent = 'Отдельные аккаунты';
    const message = document.createElement('p');
    message.textContent = 'Не удалось открыть приложение. Проверьте подключение и перезагрузите страницу.';
    view.replaceChildren(title,message);
  }
  navigator.serviceWorker?.register('sw.js').catch(()=>{});
} else {
  await import('./app.js');
}
