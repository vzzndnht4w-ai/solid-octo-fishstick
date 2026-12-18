const configKey = 'we-secure-project-v1';
const sessionKey = 'we-secure-session-v1';

export function normalizePhone(value) {
  const phone = String(value ?? '').trim().replace(/[ ()\-\u00a0\u202f]/g, '');
  if (!/^\+[1-9][0-9]{6,14}$/.test(phone))
    throw Error('Введите номер с «+» и кодом страны, например +46 70 123 45 67');
  return phone;
}

export const phoneCooldownMs = 60_000;

function phoneError(code, status, verify) {
  if (code === 'captcha_failed') return 'В этом приложении не настроена проверка безопасности. Обратитесь к администратору.';
  if (code === 'phone_provider_disabled' || status === 404 || status === 501)
    return 'Вход по телефону в этом проекте пока не подключён. Воспользуйтесь почтой.';
  if (code === 'signup_disabled') return 'Регистрация сейчас отключена. Если аккаунт уже есть, выберите «Войти».';
  if (status === 429 || code === 'over_sms_send_rate_limit' || code === 'over_request_rate_limit')
    return 'Слишком много попыток. Подождите и попробуйте снова.';
  if (verify) return 'Не удалось подтвердить код. Проверьте его или запросите новый.';
  return 'Не удалось запросить SMS. Проверьте номер и режим входа или воспользуйтесь почтой.';
}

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
  'we_client_features',
  'we_pair_state', 'we_pair_create', 'we_pair_invite', 'we_pair_join',
  'we_entry_list', 'we_entry_save', 'we_entry_to_trash', 'we_entry_trash', 'we_entry_restore',
  'we_wallet_list', 'we_wallet_save', 'we_wallet_set_archived', 'we_entry_save_with_wallet',
  'we_transfer_create', 'we_transfer_list',
  'we_wallet_adjust', 'we_wallet_adjustments',
  'we_goal_list', 'we_goal_save', 'we_goal_set_archived',
  'we_schedule_list', 'we_schedule_save', 'we_schedule_set_paused',
  'we_financial_date_list', 'we_financial_date_save', 'we_financial_date_note', 'we_financial_date_cancel',
  'we_challenge_list', 'we_challenge_create', 'we_challenge_mark',
  'we_purchase_plan_list', 'we_purchase_plan_apply',
  'we_category_list', 'we_category_save', 'we_category_set_archived', 'we_entry_save_with_category',
  'we_budget_list', 'we_budget_save',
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
    const user = {id:result.user.id,email:result.user.email};
    const data = {user, access_token:result.access_token, refresh_token:result.refresh_token};
    const next = {url:config.url, data, until:Date.now() + Number(result.expires_in || 0) * 1000};
    sessionStorage.setItem(sessionKey, JSON.stringify(next));
    current = next;
    return {user};
  }

  async function fetchJSON(url, options, timeoutMs) {
    // Older Android WebViews have AbortController but no static AbortSignal.timeout().
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(url,{...options,signal:controller.signal});
      const result = await response.json().catch(error => {
        if (controller.signal.aborted) throw error;
        return null;
      });
      return {response,result};
    } finally { clearTimeout(timeout); }
  }

  async function request(path, body, accessToken) {
    if (!config) throw Error('Сначала настройте подключение');
    let response,result;
    try {
      ({response,result} = await fetchJSON(config.url + path, {
        method:'POST',
        headers:{apikey:config.key, 'Content-Type':'application/json', ...(accessToken ? {Authorization:'Bearer '+accessToken} : {})},
        body:JSON.stringify(body),
        redirect:'error',
      },15000));
    } catch { throw Error('Нет связи с сервером'); }
    if (!response.ok) {
      const messages = {
        invalid_credentials:'Проверьте почту и пароль',
        email_not_confirmed:'Подтвердите почту по ссылке из письма',
        weak_password:'Выберите более надёжный пароль',
      };
      const code = result?.error_code || result?.code;
      const isRpc = path.startsWith('/rest/v1/rpc/');
      const serverMessage = isRpc && typeof result?.message === 'string' && /[А-Яа-яЁё]/.test(result.message)
        ? result.message : null;
      const sms = path === '/auth/v1/otp' || path === '/auth/v1/verify';
      const error = Error(sms ? phoneError(code, response.status, path.endsWith('/verify'))
        : code === 'captcha_failed' ? phoneError(code)
        : messages[code] || serverMessage ||
          (isRpc && response.status === 404 ? 'Сначала установите SQL для отдельных аккаунтов'
            : 'Запрос не выполнен. Проверьте подключение и права.'));
      error.status = response.status;
      error.code = code;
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
    if (allowConfirmation) {
      // При регистрации не принимаем сессию: ожидаем подтверждение письмом.
      if (result?.access_token || !(result?.id || result?.user?.id))
        throw Error('Не удалось начать подтверждение почты. Обратитесь к администратору проекта.');
      return null;
    }
    if (!result?.user?.email_confirmed_at || result.user.is_anonymous)
      throw Error('Подтвердите почту по ссылке из письма');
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
    async phoneAuthStatus() {
      if (!config) return 'unknown';
      try {
        const {response,result:info} = await fetchJSON(config.url + '/auth/v1/settings', {
          headers:{apikey:config.key}, redirect:'error',
        },6000);
        if (!response.ok || !info) return 'unknown';
        if (info.external?.phone === false) return 'disabled';
        if (info.external?.phone === true && info.phone_autoconfirm === true) return 'unsafe';
        if (info.external?.phone === true && info.phone_autoconfirm === false) return 'ready';
      } catch { /* Не блокируем вход по почте, если настройки Auth недоступны. */ }
      return 'unknown';
    },
    async requestPhoneCode(value, register = false) {
      if (current) throw Error('Сначала выйдите из текущего аккаунта');
      const phone = normalizePhone(value);
      const expected = ++revision;
      const result = await request('/auth/v1/otp',{phone,create_user:register === true,channel:'sms'});
      if (expected !== revision) throw Error('Вход отменён');
      // OTP возвращает пустой объект или идентификатор SMS, но не сессию.
      if (!result || typeof result !== 'object' || result.access_token)
        throw Error('Не удалось запросить SMS. Воспользуйтесь почтой или обратитесь к администратору.');
    },
    async verifyPhoneCode(value, code) {
      if (current) throw Error('Сначала выйдите из текущего аккаунта');
      const phone = normalizePhone(value);
      const token = String(code ?? '').trim();
      if (!/^[0-9]{6}$/.test(token)) throw Error('Введите шесть цифр из SMS');
      const expected = ++revision;
      const result = await request('/auth/v1/verify',{phone,token,type:'sms'});
      if (expected !== revision) throw Error('Вход отменён');
      if (!result?.user?.phone_confirmed_at || result.user.is_anonymous ||
          String(result.user.phone ?? '').replace(/^\+/, '') !== phone.slice(1))
        throw Error('Сервер не подтвердил номер. Запросите новый код.');
      return accept(result);
    },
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
