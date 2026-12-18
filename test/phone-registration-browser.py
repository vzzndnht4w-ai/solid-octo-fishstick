"""Local account smoke test: python test/phone-registration-browser.py (Playwright + Chromium)."""
import functools
import http.server
import json
import os
import shutil
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, url, theme):
    ctx = browser.new_context(viewport={"width": 375, "height": 780}, is_mobile=True,
                              color_scheme=theme, service_workers="block")
    page = ctx.new_page()
    page.clock.install()
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    state = {"phone": False, "confirm": True}
    phone = "12025550143"

    def route(request):
        api = request.request
        endpoint = api.url.removeprefix(url.rstrip("/"))
        if not endpoint.startswith(("/auth/", "/rest/")):
            return request.continue_()
        payload = api.post_data_json if api.post_data else None
        requests.append((endpoint, payload))
        status = 200
        result = {}
        if endpoint == "/auth/v1/settings":
            assert api.method == "GET" and payload is None
            result = {"external": {"phone": state["phone"]}, "phone_autoconfirm": not state["confirm"]}
        elif endpoint.startswith("/auth/v1/signup"):
            assert payload["email"] == "person@example.test"
            result = {"id": "test@example.test"}
        elif endpoint == "/auth/v1/verify":
            if payload["token"] == "000000":
                status, result = 403, {"code": "otp_expired"}
            else:
                result = {"access_token": "test", "refresh_token": "test-refresh", "expires_in": 3600,
                          "user": {"id": "synthetic", "phone": phone, "phone_confirmed_at": "2026-01-01"}}
        elif endpoint.endswith("pair_state"):
            result = {"id": "pair", "members": 2}
        elif endpoint.endswith("entry_list"):
            result = [{"id": "item", "owner": "partner", "date": "2026-01-01", "scope": "shared",
                       "kind": "expense", "title": "Общий расход", "amount": 100}]
        return request.fulfill(status=status, headers={"Access-Control-Allow-Origin": "*"},
                               content_type="application/json", body=json.dumps(result))

    ctx.route(url + "**", route)
    ctx.route("https://**", lambda request: request.abort())
    # A legacy ledger already on the device must stay private and unchanged.
    legacy_raw = json.dumps({"viewer": "max", "settings": {"onboarded": True},
                             "txs": [{"note": "SYNTHETIC_OLD_PRIVATE_LEDGER"}]})
    page.add_init_script(f"if (!localStorage.getItem('we-money-v1')) "
                         f"localStorage.setItem('we-money-v1', {json.dumps(legacy_raw)});")
    page.goto(url + "?go=secureAccounts")
    assert page.get_by_text("SYNTHETIC_OLD_PRIVATE_LEDGER", exact=False).count() == 0
    assert page.locator("[data-switch]").count() == 0
    page.get_by_label("URL проекта").fill(url)
    page.get_by_label("Публичный ключ").fill("sb_publishable_test")
    page.get_by_role("button", name="Сохранить настройки").click()
    expect(page.get_by_role("status")).to_have_text("Настройки сохранены. Подключение проверится при входе.")
    page.get_by_role("button", name="Создать аккаунт").click()
    expect(page.get_by_role("heading", name="Создание аккаунта")).to_be_visible()
    expect(page.get_by_label("Пароль")).to_have_attribute("autocomplete", "new-password")
    page.get_by_label("Электронная почта").fill("person@example.test")
    page.get_by_label("Пароль").fill("test-password")
    page.get_by_role("button", name="Зарегистрироваться по почте").click()
    expect(page.get_by_role("status")).to_have_text("Подтвердите адрес по ссылке из письма и войдите.")
    expect(page.get_by_label("Пароль")).to_have_attribute("autocomplete", "current-password")
    assert page.get_by_label("Электронная почта").input_value() == "person@example.test"
    assert page.get_by_label("Пароль").input_value() == ""

    phone_tab = page.get_by_role("button", name="По телефону")
    email_tab = page.get_by_role("button", name="По почте")
    phone_tab.click()
    expect(page.get_by_text("Вход по телефону в этом проекте пока не подключён.", exact=False)).to_be_visible()
    expect(page.get_by_label("Номер телефона")).to_have_count(0)
    assert not any(path.endswith("/otp") for path, _ in requests)
    email_tab.click()
    state.update(phone=True, confirm=False)
    phone_tab.click()
    expect(page.get_by_text("администратор не включит подтверждение номера", exact=False)).to_be_visible()
    expect(page.get_by_label("Номер телефона")).to_have_count(0)
    email_tab.click()
    state.update(confirm=True)
    page.get_by_role("button", name="Создать аккаунт").click()
    phone_tab.click()
    field = page.get_by_label("Номер телефона")
    field.fill("2025550143")
    page.get_by_role("button", name="Получить код по SMS").click()
    expect(page.get_by_role("alert")).to_contain_text("кодом страны")
    field.fill("+1 (202) 555-0143")
    page.get_by_role("button", name="Получить код по SMS").click()
    code = page.get_by_label("Код из SMS")
    expect(code).to_be_focused()
    expect(page.get_by_role("button", name="Повторить через", exact=False)).to_be_disabled()
    assert page.locator("body").evaluate("el=>el.scrollWidth") == 375
    page.clock.fast_forward(61_000)
    page.get_by_role("button", name="Запросить код ещё раз").click()
    expect(page.get_by_role("status")).to_contain_text("Запрос принят")
    code.fill("000000")
    page.get_by_role("button", name="Подтвердить код и войти").click()
    expect(page.get_by_role("alert")).to_contain_text("Не удалось подтвердить код")
    code.fill("042731")
    page.get_by_role("button", name="Подтвердить код и войти").click()
    expect(page.locator(".sa-account-menu summary")).to_be_visible()
    page.get_by_role("button", name="Общие").click()
    expect(page.get_by_text("Общий расход")).to_be_visible()
    assert phone not in page.locator("body").inner_text()
    assert page.evaluate("(number) => !JSON.stringify(sessionStorage).includes(number)", phone)
    page.locator(".sa-account-menu summary").click()
    page.get_by_role("button", name="Выйти").click()
    page.clock.fast_forward(61_000)
    page.get_by_label("Номер телефона").fill("+" + phone)
    page.get_by_role("button", name="Получить код по SMS").click()
    expect(page.get_by_label("Код из SMS")).to_be_visible()
    assert [payload["create_user"] for path, payload in requests if path.endswith("/otp")] == [True, True, False]
    page.get_by_role("button", name="Изменить номер").click()
    expect(page.get_by_label("Номер телефона")).to_have_value("+" + phone)
    assert page.evaluate("localStorage.getItem('we-money-v1')") == legacy_raw
    assert page.evaluate("sessionStorage.getItem('we-secure-session-v1')") is None
    assert "SYNTHETIC_OLD_PRIVATE_LEDGER" not in json.dumps(requests, ensure_ascii=False)
    assert not errors, errors
    ctx.close()


if __name__ == "__main__":
    base = Path(__file__).resolve().parents[1]
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=base))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=None if os.environ.get("WE_USE_PLAYWRIGHT_CHROMIUM") else shutil.which("chromium"))
            for theme in ("light", "dark"):
                check(browser, f"http://127.0.0.1:{server.server_port}/", theme)
            print("PASS: registration, phone unavailable, resend, OTP failure, sign-in, privacy; light/dark at 375px")
    finally:
        server.shutdown()
