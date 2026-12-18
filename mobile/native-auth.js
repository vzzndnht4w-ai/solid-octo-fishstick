// Bridge works with the iOS Keychain implementation or the same Android Keystore contract.
export async function openNativeAuth(capacitor, origin) {
  const plugin = capacitor?.Plugins?.WeMoneyAuth;
  const methods = ['readSession','writeSession','clearSession','consumeEmailReturn','addListener'];
  if (!plugin || !methods.every(name => typeof plugin[name] === 'function'))
    throw Error('Защищённое хранилище недоступно в этой сборке');
  let {value = null} = await plugin.readSession();
  if (value !== null && typeof value !== 'string') throw Error('Не удалось открыть защищённую сессию');
  if (value) {
    let saved;
    try { saved = JSON.parse(value); } catch { /* Damaged or obsolete record. */ }
    if (saved?.url !== origin) {
      await plugin.clearSession();
      value = null;
    }
  }
  return {
    storage: {
      getItem: () => value,
      async setItem(_key,next) { await plugin.writeSession({value:next}); value = next; },
      async removeItem(_key) { await plugin.clearSession(); value = null; },
    },
    async watchEmailReturn(onReturn) {
      const consume = async () => {
        const {received} = await plugin.consumeEmailReturn();
        if (received === true) onReturn();
      };
      await plugin.addListener('emailReturn', () => { void consume().catch(() => {}); });
      await consume();
    },
  };
}
