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
await build({output:process.argv[1],env:{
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
            result = []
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


if __name__ == "__main__":
    repo = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory(prefix="we-native-auth-smoke-") as output:
        subprocess.run(["node","--input-type=module","-e",BUILD,output],cwd=repo,check=True)
        handler = functools.partial(Handler,directory=output)
        with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            executable = os.getenv("CHROMIUM_PATH")
            if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
                executable = shutil.which("chromium")
            browser = pw.chromium.launch(executable_path=executable)
            try:
                base = f"http://127.0.0.1:{server.server_port}/"
                check(browser, base)
                print("PASS: iOS public entry, mocked email return, OS session restore/clear and OTP; no live auth")
                check(browser, base, android=True)
                print("PASS: Android public entry, About without payload, mocked native auth; no live auth")
            finally:
                browser.close()
                server.shutdown()
