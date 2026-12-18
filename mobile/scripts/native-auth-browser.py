"""Smoke собранного public entry point: подставной Keychain, email и SMS, без внешнего трафика."""
import functools
import http.server
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


BUILD = """
import { build } from './mobile/scripts/build-web.mjs';
await build({output:process.argv[1],env:process.argv[2] === 'backend-free' ? {} : {
  WE_IOS_SUPABASE_URL:'https://auth.example.test',
  WE_IOS_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic_preview',
  WE_IOS_AUTH_CONFIRM_URL:'https://app.example.test/email-confirmed'
}});
"""
BRIDGE = """
(() => {
  let listener;
  window.Capacitor = {Plugins:{WeMoneyAuth:{
    readSession: () => mockOS('read'),
    writeSession: ({value}) => mockOS('write',value),
    clearSession: () => mockOS('clear'),
    consumeEmailReturn: () => mockOS('consume'),
    async addListener(name,fn) {
      if (name !== 'emailReturn') throw Error('unexpected native event');
      listener = fn;
    }
  }}};
  window.mockEmailReturn = async () => {
    await mockOS('return');
    listener?.();
  };
})();
"""
ANDROID_ABOUT = """
(() => {
  window.androidBridge = {};
  window.mockAboutCalls = [];
  const cap = window.Capacitor ||= {};
  cap.PluginHeaders = [{name:'WeAbout',methods:[{name:'open',rtype:'promise'}]}];
  cap.nativePromise = async (plugin, method, params) => {
    if (plugin !== 'WeAbout' || method !== 'open' || params != null) {
      throw Error('Unexpected Android About payload');
    }
    window.mockAboutCalls.push(method);
  };
})();
"""
PHONE = "+12025550143"


def check(browser, base, *, android=False):
    fake_os = {"record":None,"received":False}
    writes, network, errors = [], [], []
    confirmed_email = False
    wallets, transfers, adjustments, categories, entries = {}, {}, {}, {}, {}

    def os_bridge(source, action, value=None):
        if action == "read":
            return {"value":fake_os["record"]}
        if action == "write":
            writes.append(json.loads(value))
            fake_os["record"] = value
        elif action == "clear":
            fake_os["record"] = None
        elif action == "return":
            fake_os["received"] = True
        elif action == "consume":
            result = fake_os["received"]
            fake_os["received"] = False
            return {"received":result}
        else:
            raise AssertionError("Unexpected bridge call: " + action)
        return {}

    def route(request):
        req = request.request
        if req.url.startswith(base):
            return request.continue_()
        if not req.url.startswith("https://auth.example.test/"):
            return request.abort()
        origin = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET,POST,OPTIONS",
                  "Access-Control-Allow-Headers":"apikey, authorization, content-type"}
        if req.method == "OPTIONS":
            return request.fulfill(status=204,headers=origin)
        url = urlparse(req.url)
        path, query = url.path, parse_qs(url.query)
        payload = req.post_data_json if req.post_data else None
        network.append((path,query,payload))
        status = 200
        if path == "/auth/v1/signup":
            assert query["redirect_to"] == ["https://app.example.test/email-confirmed"]
            assert payload["email"] == "person@example.test"
            result = {"id":"pending-email"}
        elif path == "/auth/v1/token":
            assert query["grant_type"] == ["password"] and payload["email"] == "person@example.test"
            if confirmed_email:
                result = {"access_token":"synthetic-email-access","refresh_token":"synthetic-email-refresh",
                          "expires_in":3600,"user":{"id":"email-person","email":"person@example.test",
                                                    "email_confirmed_at":"2026-01-01T10:00:00Z"}}
            else:
                status, result = 400, {"error_code":"email_not_confirmed"}
        elif path == "/auth/v1/settings":
            result = {"external":{"phone":True},"phone_autoconfirm":False}
        elif path == "/auth/v1/otp":
            assert payload == {"phone":PHONE,"create_user":False,"channel":"sms"}
            result = {}
        elif path == "/auth/v1/verify":
            assert payload == {"phone":PHONE,"token":"123456","type":"sms"}
            result = {"access_token":"synthetic-phone-access","refresh_token":"synthetic-phone-refresh",
                      "expires_in":3600,"user":{"id":"phone-person","phone":PHONE[1:],
                                                "phone_confirmed_at":"2026-01-01T10:00:00Z"}}
        elif path == "/rest/v1/rpc/we_pair_state":
            result = None
        elif path == "/rest/v1/rpc/we_entry_list":
            result = list(entries.values()) if req.headers.get("authorization") == "Bearer synthetic-email-access" else []
        elif path.startswith("/rest/v1/rpc/we_"):
            assert req.headers.get("authorization") == "Bearer synthetic-email-access"
            rpc = path.rsplit("/",1)[1]
            owner = "email-person"
            ident = (payload or {}).get("p_id")
            if rpc == "we_wallet_list":
                result = list(wallets.values())
            elif rpc == "we_wallet_save":
                assert payload["p_scope"] == "personal"
                wallets[ident] = {"id":ident,"owner":owner,"scope":"personal","kind":payload["p_kind"],
                                  "name":payload["p_name"],"archived_at":None,"opening_available":True,"balance":"0"}
                result = wallets[ident]
            elif rpc == "we_wallet_adjustments":
                result = list(adjustments.values())
            elif rpc == "we_wallet_adjust":
                w = wallets[payload["p_wallet_id"]]
                assert w["balance"] == payload["p_expected"] and w["owner"] == owner
                assert (payload["p_kind"] == "opening") == w["opening_available"]
                result = {k[2:]:v for k,v in payload.items()}
                result.update(owner=owner,created_at="2026-01-01T10:00:00Z",
                              amount=str(int(result["target"])-int(result["expected"])))
                adjustments[ident] = result
                w.update(balance=result["target"],opening_available=False)
            elif rpc == "we_transfer_list":
                result = list(transfers.values())
            elif rpc == "we_transfer_create":
                src, dst = wallets[payload["p_from_wallet_id"]], wallets[payload["p_to_wallet_id"]]
                assert src["owner"] == dst["owner"] == owner and src["id"] != dst["id"]
                src["balance"] = str(int(src["balance"])-payload["p_amount"])
                dst["balance"] = str(int(dst["balance"])+payload["p_amount"])
                dst["opening_available"] = False
                result = {k[2:]:v for k,v in payload.items()}
                result.update(owner=owner,scope="personal",kind="transfer")
                transfers[ident] = result
            elif rpc == "we_category_list":
                result = list(categories.values())
            elif rpc == "we_category_save":
                assert payload["p_scope"] == "personal" and payload["p_kind"] == "expense"
                categories[ident] = {"id":ident,"owner":owner,"scope":"personal","kind":"expense",
                                     "name":payload["p_name"],"archived_at":None}
                result = categories[ident]
            elif rpc == "we_entry_save_with_category":
                w, c = wallets[payload["p_wallet_id"]],categories[payload["p_category_id"]]
                assert w["owner"] == c["owner"] == owner and w["scope"] == c["scope"] == payload["p_scope"]
                assert c["kind"] == payload["p_kind"] == "expense"
                w["balance"] = str(int(w["balance"])-payload["p_amount"])
                result = {k[2:]:v for k,v in payload.items()}
                result["owner"] = owner
                entries[ident] = result
            else:
                raise AssertionError("Unexpected RPC: " + rpc)
        elif path == "/auth/v1/logout":
            assert fake_os["record"] is None
            result = {}
        else:
            raise AssertionError("Unexpected request: " + path)
        request.fulfill(status=status, headers=origin,content_type="application/json",body=json.dumps(result))

    def button(page,label):
        return page.get_by_role("button",name=label,exact=True)

    def verify_no_web_session(page):
        assert page.evaluate("!Object.keys(sessionStorage).length && !Object.keys(localStorage).length")

    context = browser.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True,service_workers="block")
    context.expose_binding("mockOS",os_bridge)
    platform = ANDROID_ABOUT if android else "window.webkit={messageHandlers:{bridge:{}}};"
    context.add_init_script(BRIDGE + platform)
    context.route("**/*",route)
    page = context.new_page()
    page.on("pageerror",lambda error: errors.append(str(error)))
    page.goto(base+"?project=https://not-our-backend.example.test#access_token=forged")
    expect(button(page,"Войти по почте")).to_be_visible()
    about = button(page,"О приложении")
    if android:
        expect(about).to_be_visible()
        assert page.evaluate("window.mockAboutCalls") == []
        about.click()
        page.wait_for_function("window.mockAboutCalls.length === 1")
        assert page.evaluate("window.mockAboutCalls") == ["open"]
    else:
        expect(about).to_have_count(0)
    assert not network and not writes
    expect(page.get_by_text("Настройка Supabase",exact=True)).to_have_count(0)
    expect(page.get_by_text("Открыть прежнюю локальную версию",exact=True)).to_have_count(0)

    button(page,"Создать аккаунт").click()
    page.get_by_label("Электронная почта").fill("person@example.test")
    page.get_by_label("Пароль").fill("synthetic-password")
    button(page,"Зарегистрироваться по почте").click()
    expect(page.locator("#view").get_by_role("status")).to_contain_text("Подтвердите адрес")
    assert not writes
    page.evaluate("mockEmailReturn()")
    expect(page.locator("#view").get_by_role("status")).to_have_text("Если почта подтверждена, войдите с паролем.")
    assert not writes

    page.get_by_label("Пароль").fill("synthetic-password")
    button(page,"Войти по почте").click()
    expect(page.get_by_role("alert")).to_have_text("Подтвердите почту по ссылке из письма")
    assert not writes
    confirmed_email = True
    button(page,"Войти по почте").click()
    expect(button(page,"Выйти")).to_be_visible()
    assert writes[-1]["data"]["access_token"] == "synthetic-email-access"
    verify_no_web_session(page)
    page.reload()
    expect(button(page,"Выйти")).to_be_visible()
    assert len(writes) == 1

    button(page,"Счета").click()
    for title in ("Наличные","Карман"):
        button(page,"Добавить счёт").click()
        page.get_by_label("Название счёта").fill(title)
        button(page,"Сохранить счёт").click()
        expect(page.get_by_text(title,exact=True)).to_be_visible()
    cash = next(w["id"] for w in wallets.values() if w["name"] == "Наличные")
    pocket = next(w["id"] for w in wallets.values() if w["name"] == "Карман")
    button(page,"Задать начальный остаток: Наличные").click()
    page.get_by_label("Фактический остаток, ₽").fill("100")
    button(page,"Проверить остаток").click()
    button(page,"Записать начальный остаток").click()
    expect(page.locator("#view").get_by_role("status")).to_contain_text("Начальный остаток записан")

    button(page,"Переводы между счетами").click()
    button(page,"Записать личный перевод").click()
    page.locator("select[name=from_wallet_id]").select_option(cash)
    page.locator("select[name=to_wallet_id]").select_option(pocket)
    page.locator("[name=amount]").fill("25")
    button(page,"Записать перевод").click()
    expect(page.get_by_text("Наличные → Карман",exact=True)).to_be_visible()
    assert len(transfers) == 1 and not entries

    button(page,"Счета").click()
    button(page,"Сверить остаток: Наличные").click()
    expect(page.get_by_text("Наличные · Текущий остаток:",exact=False)).to_contain_text("75")
    page.get_by_label("Фактический остаток, ₽").fill("80")
    button(page,"Проверить остаток").click()
    button(page,"Записать корректировку").click()
    expect(page.locator("#view").get_by_role("status")).to_contain_text("Корректировка записана")
    assert len(adjustments) == 2 and not entries

    button(page,"Личные").click()
    button(page,"Категории").click()
    button(page,"Добавить категорию").click()
    page.get_by_label("Название категории").fill("Продукты")
    button(page,"Сохранить категорию").click()
    expect(page.get_by_text("Продукты",exact=True)).to_be_visible()
    category = next(iter(categories))
    button(page,"К операциям").click()
    button(page,"Добавить операцию").click()
    page.get_by_label("Название",exact=True).fill("Покупка")
    page.get_by_label("Сумма, ₽").fill("12,50")
    page.locator("select[name=wallet_id]").select_option(pocket)
    page.locator("select[name=category_id]").select_option(category)
    button(page,"Сохранить").click()
    expect(page.get_by_text("Покупка",exact=True)).to_be_visible()
    entry = next(iter(entries.values()))
    assert (entry["wallet_id"],entry["category_id"],entry["amount"]) == (pocket,category,1250)
    assert (wallets[cash]["balance"],wallets[pocket]["balance"]) == ("8000","1250")
    assert len(entries) == 1 and "synthetic-email-access" in fake_os["record"]
    verify_no_web_session(page)

    button(page,"Выйти").click()
    expect(page.locator("#view").get_by_role("status")).to_have_text("Вы вышли из аккаунта.")
    assert fake_os["record"] is None

    button(page,"По телефону").click()
    page.get_by_label("Номер телефона").fill(PHONE)
    button(page,"Получить код по SMS").click()
    page.get_by_label("Код из SMS").fill("123456")
    button(page,"Подтвердить код и войти").click()
    expect(button(page,"Выйти")).to_be_visible()
    assert writes[-1]["data"]["access_token"] == "synthetic-phone-access"
    expect(page.get_by_text("Покупка",exact=True)).to_have_count(0)
    assert PHONE[1:] not in fake_os["record"]
    verify_no_web_session(page)
    button(page,"Выйти").click()
    expect(page.locator("#view").get_by_role("status")).to_have_text("Вы вышли из аккаунта.")
    assert fake_os["record"] is None and not errors
    context.close()

    no_bridge = browser.new_context(service_workers="block")
    if android: no_bridge.add_init_script(ANDROID_ABOUT)
    no_bridge.route("**/*",route)
    page = no_bridge.new_page()
    traffic = len(network)
    page.goto(base)
    expect(page.locator("#view").get_by_role("status")).to_contain_text("Не удалось открыть приложение")
    assert len(network) == traffic
    verify_no_web_session(page)
    no_bridge.close()


def check_backend_free(browser, base):
    context = browser.new_context(service_workers="block")
    attempted = []

    def route(request):
        if request.request.url.startswith(base):
            return request.continue_()
        attempted.append(request.request.url)
        return request.abort()

    context.route("**/*",route)
    page = context.new_page()
    page.goto(base+"?backend=https://not-our-backend.example.test")
    expect(page.get_by_role("status")).to_contain_text("Эта сборка пока не подключена к сервису.")
    expect(page.get_by_role("button",name="Войти по почте")).to_have_count(0)
    assert not attempted
    assert page.evaluate("!Object.keys(sessionStorage).length && !Object.keys(localStorage).length")
    context.close()


if __name__ == "__main__":
    repo = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory(prefix="we-native-auth-smoke-") as output:
        for directory in ("configured","backend-free"):
            subprocess.run(["node","--input-type=module","-e",BUILD,str(Path(output)/directory),directory],cwd=repo,check=True)
        handler = functools.partial(Handler,directory=output)
        with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            executable = os.getenv("CHROMIUM_PATH")
            if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
                executable = shutil.which("chromium")
            browser = pw.chromium.launch(executable_path=executable)
            try:
                base = f"http://127.0.0.1:{server.server_port}/"
                check_backend_free(browser, base+"backend-free/")
                for android, platform in ((False, "iOS"), (True, "Android")):
                    check(browser, base+"configured/", android=android)
                    about = ", About без передачи данных" if android else ""
                    print(f"PASS: {platform} public entry: native auth, wallet, transfer, reconciliation and categories{about}; synthetic API only")
            finally:
                browser.close()
                server.shutdown()
