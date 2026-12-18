import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authConfig } from '../../lib/auth.js';

const mobile = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(mobile, '..');

function https(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Нужен корректный HTTPS-адрес'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error('Нужен внешний HTTPS-адрес без логина, пароля и фрагмента');
  return url;
}

export function buildConfig(env) {
  const { WE_IOS_SUPABASE_URL: url, WE_IOS_SUPABASE_PUBLISHABLE_KEY: key,
    WE_IOS_AUTH_CONFIRM_URL: confirmationUrl } = env;
  if (!url && !key && !confirmationUrl) return null;
  if (!url || !key || !confirmationUrl) throw Error('Задайте все три переменные WE_IOS_* для настроенной сборки');
  if (!/^sb_publishable_[\w-]+$/.test(key))
    throw Error('В приложение разрешён только публичный ключ Supabase publishable');
  return { ...authConfig(https(url).href, key), confirmationUrl: https(confirmationUrl).href };
}

export async function build({ env = process.env, output = join(mobile, 'www') } = {}) {
  const config = buildConfig(env);
  const template = await readFile(join(mobile, 'index.html'), 'utf8');
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  const fromRoot = [
    // Deliberately only the authenticated screen graph, never the legacy router/storage or PWA worker.
    'style.css', 'css/secure-accounts.css', 'screens/secureAccounts.js', 'screens/secureWallets.js',
    'screens/secureWalletBalances.js', 'screens/secureCategories.js', 'lib/auth.js', 'ledger.js',
    'lib/vendor/onest/Onest.ttf', 'lib/vendor/onest/OFL.txt',
  ];
  for (const file of fromRoot) {
    const target = join(output, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(root, file), target);
  }
  for (const file of ['public-start.js', 'native-auth.js']) await copyFile(join(mobile, file), join(output, file));
  await copyFile(join(mobile, 'node_modules/@capacitor/core/dist/index.js'), join(output, 'capacitor-core.js'));
  await copyFile(join(mobile, 'node_modules/@capacitor/core/LICENSE'), join(output, 'CAPACITOR-LICENSE.txt'));
  await writeFile(join(output, 'index.html'), template.replace('__WE_CONNECT__', config?.url ?? "'none'"));
  await writeFile(join(output, 'public-config.js'), `export default ${JSON.stringify(config)};\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await build(); } catch (error) {
    console.error('Не удалось собрать мобильные ресурсы:', error.message);
    process.exitCode = 1;
  }
}
