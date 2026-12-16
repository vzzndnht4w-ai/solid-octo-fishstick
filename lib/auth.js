const configKey = 'we-secure-project-v1';
const sessionKey = 'we-secure-session-v1';

export function authConfig(url, key) {
  let project;
  try { project = new URL(url.trim()); }
  catch { throw Error('Укажите адрес проекта Supabase'); }
  const local = ['127.0.0.1','localhost','[::1]'].includes(project.hostname);
  if (!(project.protocol === 'https:' || (local && project.protocol === 'http:')) ||
      project.pathname !== '/' || project.username || project.password || project.search || project.hash) {
    throw Error('Укажите HTTPS-адрес проекта без пути и параметров');
  }
  key = key.trim();
  if (!/^sb_publishable_[\w-]+$/.test(key)) {
    try {
      const [,claims] = key.split('.');
      if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key) ||
          JSON.parse(atob(claims.replace(/-/g,'+').replace(/_/g,'/'))).role !== 'anon') throw Error();
    } catch { throw Error('Нужен публичный ключ publishable или anon'); }
  }
  return {url:project.origin,key};
}

const read = (storage, key) => {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
};

const rpcNames = new Set([
  'we_pair_state', 'we_pair_create', 'we_pair_invite', 'we_pair_join',
  'we_entry_list', 'we_entry_save', 'we_entry_delete',
]);

export function createAuthClient(configStorage, sessionStorage, fetcher = globalThis.fetch, confirmationUrl) {
  let config = null;
  try {
    const saved = read(configStorage, configKey);
    if (saved) config = authConfig(saved.url,saved.key);
  } catch { /* Пользователь может указать актуальные настройки. */ }
  let current = read(sessionStorage,sessionKey);
  if (current?.url !== config?.url || !current?.data?.user?.id) current = null;
  let refreshJob;
  let revision = 0;

  function clear() {
    revision++;
    current = null;
    sessionStorage.removeItem(sessionKey);
  }

  function accept(result) {
    if (!result?.user?.id || !result.access_token || !result.refresh_token)
      throw Error('Сервер не вернул данные для входа');
    current = { url:config.url, data:result, until:Date.now() + Number(result.expires_in || 0) * 1000 };
    sessionStorage.setItem(sessionKey,JSON.stringify(current));
    return {user:result.user};
  }

  async function request(path, body, accessToken) {
    if (!config) throw Error('Сначала настройте подключение');
    let response;
    try {
      response = await fetcher(config.url + path, {
        method:'POST',
        headers:{apikey:config.key, 'Content-Type':'application/json', ...(accessToken ? {Authorization:'Bearer '+accessToken} : {})},
        body:JSON.stringify(body),
        redirect:'error',
        signal:AbortSignal.timeout(15000),
      });
    } catch { throw Error('Нет связи с сервером'); }
    const result = await response.json().catch(()=>null);
    if (!response.ok) {
      const messages = {
        invalid_credentials:'Проверьте почту и пароль',
        email_not_confirmed:'Подтвердите почту по ссылке из письма',
        weak_password:'Выберите более надёжный пароль',
      };
      const serverMessage = typeof result?.message === 'string' && /[А-Яа-яЁё]/.test(result.message)
        ? result.message : null;
      const error = Error(messages[result?.error_code] || serverMessage ||
        (response.status === 404 ? 'Сначала установите SQL для отдельных аккаунтов' : 'Запрос не выполнен. Проверьте подключение и права.'));
      error.status = response.status;
      throw error;
    }
    return result;
  }

  async function token() {
    if (!current) throw Error('Войдите в свой аккаунт');
    if (current.until > Date.now() + 30000) return current.data.access_token;
    if (!refreshJob) {
      const expected = revision;
      refreshJob = request('/auth/v1/token?grant_type=refresh_token',{refresh_token:current.data.refresh_token})
        .then(result=>{
          if (revision !== expected) throw Error('Сессия закрыта');
          if (result?.user?.id !== current?.data.user.id) {
            clear();
            throw Error('Сессия изменилась. Войдите заново.');
          }
          accept(result);
          return current.data.access_token;
        })
        .catch(error=>{ if (revision === expected && [400,401,403].includes(error.status)) clear(); throw error; })
        .finally(()=>{ refreshJob = null; });
    }
    return refreshJob;
  }

  async function signIn(path, email, password, allowConfirmation = false) {
    if (current) throw Error('Сначала выйдите из текущего аккаунта');
    const expected = ++revision;
    const result = await request(path,{email:email.trim(),password});
    if (expected !== revision) throw Error('Вход отменён');
    if (allowConfirmation && !result?.access_token) return null;
    return accept(result);
  }

  return {
    settings:()=>config && {...config},
    session:()=>current && {user:{id:current.data.user.id,email:current.data.user.email}},
    configure(url,key) {
      if (current) throw Error('Сначала выйдите из текущего аккаунта');
      const next = authConfig(url,key);
      configStorage.setItem(configKey,JSON.stringify(next));
      revision++;
      config = next;
    },
    login:(email,password)=>signIn('/auth/v1/token?grant_type=password',email,password),
    register:(email,password)=>signIn(
      '/auth/v1/signup' + (confirmationUrl ? '?redirect_to='+encodeURIComponent(confirmationUrl) : ''),
      email,password,true
    ),
    async logout() {
      const accessToken = current?.data.access_token;
      clear();
      if (accessToken) await request('/auth/v1/logout?scope=local',{},accessToken).catch(()=>{});
    },
    async rpc(name,params={}) {
      if (!rpcNames.has(name)) throw Error('Неизвестная операция');
      const expected = revision;
      const accessToken = await token();
      if (revision !== expected) throw Error('Сессия закрыта');
      const result = await request('/rest/v1/rpc/'+name,params,accessToken);
      if (revision !== expected) throw Error('Сессия закрыта');
      return result;
    },
  };
}
