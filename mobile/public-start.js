import { createAuthClient } from './lib/auth.js';
import { renderSecure } from './screens/secureAccounts.js';
import config from './public-config.js';
import { Capacitor, registerPlugin } from './capacitor-core.js';
import { openNativeAuth } from './native-auth.js';

const root = document.getElementById('view');
if (Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('WeAbout')) {
  const panel = document.getElementById('public-about');
  const status = document.getElementById('public-about-status');
  const about = registerPlugin('WeAbout');
  document.getElementById('open-public-about').addEventListener('click', async () => {
    status.textContent = '';
    try { await about.open(); }
    catch { status.textContent = 'Не удалось открыть «О приложении». Попробуйте ещё раз.'; }
  });
  panel.hidden = false;
}
function message(text) {
  const box = document.createElement('section');
  box.className = 'secure';
  const heading = document.createElement('h1');
  heading.textContent = 'Мы';
  const detail = document.createElement('p');
  detail.setAttribute('role', 'status');
  detail.textContent = text;
  box.append(heading, detail);
  root.replaceChildren(box);
}

if (!config) {
  message('Эта сборка пока не подключена к сервису. Установите настроенную версию приложения.');
} else {
  try {
    // Только конфигурация из сборки. Параметры URL, локальный профиль и сохранённый
    // URL проекта браузерной версии не могут переключить базу в публичной версии.
    const buildStorage = {
      getItem: () => JSON.stringify(config),
      setItem: () => { throw Error('Настройки сервиса задаются при сборке'); },
    };
    const native = await openNativeAuth(window.Capacitor, config.url);
    const api = createAuthClient(buildStorage, native.storage, window.fetch.bind(window), config.confirmationUrl);
    await renderSecure(root, api, { publicApp: true });
    await native.watchEmailReturn(() => {
      const status = root.querySelector('[role=status]');
      if (status && !api.session()) status.textContent = 'Если почта подтверждена, войдите с паролем.';
    }).catch(() => {});
  } catch {
    message('Не удалось открыть приложение. Закройте его и попробуйте снова.');
  }
}
