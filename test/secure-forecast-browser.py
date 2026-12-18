"""Secure web forecast through the real PWA entrypoint; an isolated synthetic RPC fixture."""
import functools
import http.server
import json
import os
import shutil
import threading
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def entry(ident, actor, date, title, amount, *, scope="personal", kind="expense"):
    return dict(id=ident, owner=actor, scope=scope, kind=kind, title=title, date=date, amount=amount)


def verify(browser, base):
    entries = [
        entry("a-today", "alpha", "2026-01-30", "Учтено сегодня", 87000),
        entry("a1", "alpha", "2026-01-31", "Корзина <тест>", 1001),
        entry("a2", "alpha", "2026-02-01", "Подписка автора", 999),
        entry("a3", "alpha", "2026-02-01", "Будущий доход", 95000, kind="income"),
        entry("a4", "alpha", "2026-02-02", "В день зарплаты", 15000),
        entry("b1", "beta", "2026-01-31", "Личный расход партнёра", 3310),
        entry("s1", "alpha", "2026-02-01", "Общий платёж автора", 4005, scope="shared"),
        entry("s2", "beta", "2026-01-31", "Общий платёж партнёра", 950, scope="shared"),
    ]
    calls, page_errors, remote = [], [], []
    unavailable = False

    def intercept(route):
        req = route.request
        if not req.url.startswith(base):
            remote.append(req.url)
            return route.abort()
        endpoint = urlparse(req.url).path
        if not endpoint.startswith(("/auth/", "/rest/")):
            return route.continue_()
        status = 200
        if endpoint == "/auth/v1/token":
            email = req.post_data_json["email"]
            actor = email.split("@")[0]
            assert actor in ("alpha", "beta")
            result = {"access_token": actor, "refresh_token": "fixture", "expires_in": 3600,
                      "user": {"id": actor, "email": email, "email_confirmed_at": "2026-01-01T10:00:00Z"}}
        elif endpoint == "/auth/v1/logout":
            result = {}
        else:
            actor = req.headers["authorization"].removeprefix("Bearer ")
            assert actor in ("alpha", "beta")
            name = endpoint.rsplit("/", 1)[1]
            assert req.post_data_json == {}, (name, req.post_data_json)
            calls.append((actor, name))
            if name == "we_client_features":
                result = {}
            elif name == "we_pair_state":
                result = {"id": "pair", "members": 2}
            elif name == "we_entry_list":
                if unavailable:
                    status, result = 503, {"message": "Fixture temporarily unavailable"}
                else:
                    result = [e for e in entries if e["owner"] == actor or e["scope"] == "shared"]
            else:
                raise AssertionError("Unexpected RPC: " + name)
        route.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def button(page, title):
        return page.get_by_role("button", name=title, exact=True)

    def signin(page, actor):
        page.get_by_label("Электронная почта").fill(actor + "@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        button(page,"Войти по почте").click()
        expect(button(page,"Планы")).to_be_visible()

    def connect(actor,width,theme):
        ctx = browser.new_context(viewport={"width":width,"height":800},is_mobile=True,has_touch=True,
                                  color_scheme=theme,timezone_id="Europe/Stockholm",service_workers="block")
        ctx.set_default_timeout(6000)
        ctx.route("**/*",intercept)
        page = ctx.new_page()
        page.on("pageerror",lambda error: page_errors.append(str(error)))
        page.clock.set_fixed_time(datetime(2026,1,30,12,tzinfo=timezone.utc))
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base.rstrip("/"))
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        signin(page,actor)
        return ctx,page

    def forecast(page):
        button(page,"Планы").click()
        button(page,"Прогноз до зарплаты").press("Enter")
        expect(page.get_by_role("heading",name="Прогноз до зарплаты")).to_be_focused()
        expect(page.locator('[data-forecast-result]')).to_be_hidden()

    def calculate(page, amount="100", day="2"):
        page.get_by_label("День зарплаты").fill(day)
        page.get_by_label("Сумма на сегодня").fill(amount)
        button(page,"Рассчитать сценарий").press("Enter")
        expect(page.get_by_role("heading",name="Расчёт сценария")).to_be_focused()
        return page.locator('[data-forecast-result]')

    def shared(page):
        home = button(page,"Главная")
        if home.count():
            home.click()
        button(page,"Общие").click()
        expect(button(page,"Общие")).to_have_attribute("aria-pressed","true")
        forecast(page)
        expect(page.get_by_text("Общий расчёт.", exact=False)).to_be_visible()

    ca, author = connect("alpha",320,"dark")
    cb, partner = connect("beta",390,"light")
    forecast(author)
    before = len(calls)
    author.get_by_text("Резерв, другие списания и покупка",exact=True).click()
    author.get_by_label("Дополнительный резерв").fill("10,50")
    author.get_by_label("Другие списания, ₽").fill("5,50")
    author.get_by_label("Цена пробной покупки").fill("11")
    result = calculate(author)
    expect(result.locator('time[datetime="2026-02-02"]')).to_be_visible()
    expect(result.get_by_text("17,66 ₽",exact=True)).to_be_visible()
    expect(result.get_by_text("53 ₽",exact=True)).to_be_visible()
    result.get_by_text("Будущие расходы из журнала: 2",exact=True).click()
    expect(result.get_by_text("Корзина <тест>",exact=False)).to_be_visible()
    expect(result.get_by_text("Личный расход партнёра",exact=False)).to_have_count(0)
    expect(result.get_by_text("В день зарплаты",exact=False)).to_have_count(0)
    assert len(calls) == before
    assert author.evaluate("document.documentElement.scrollWidth") == 320
    author.get_by_label("Цена пробной покупки").fill("1,002")
    expect(result).to_be_hidden()
    button(author,"Рассчитать сценарий").click()
    expect(author.get_by_text("Резерв, списания и цена покупки",exact=False)).to_be_focused()
    button(author,"К планам").click()
    expect(button(author,"Прогноз до зарплаты")).to_be_focused()

    forecast(partner)
    result = calculate(partner)
    expect(result.get_by_text("66,90 ₽",exact=True)).to_be_visible()
    expect(result.get_by_text("Корзина <тест>",exact=False)).to_have_count(0)
    expect(result.get_by_text("Будущие расходы из журнала: 1",exact=True)).to_be_visible()

    for page,width in ((author,320),(partner,390)):
        shared(page)
        result = calculate(page)
        expect(result.get_by_text("50,45 ₽",exact=True)).to_be_visible()
        result.get_by_text("Будущие расходы из журнала: 2",exact=True).click()
        expect(result.get_by_text("Общий платёж автора",exact=False)).to_be_visible()
        expect(result.get_by_text("Общий платёж партнёра",exact=False)).to_be_visible()
        expect(result.get_by_text("Личный расход партнёра",exact=False)).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth") == width

    unavailable = True
    button(partner,"Обновить журнал").click()
    expect(partner.get_by_text("Без обновлённого журнала расчёт недоступен.",exact=True)).to_be_visible()
    expect(partner.get_by_label("Сумма на сегодня")).to_have_count(0)
    expect(partner.locator('[data-forecast-result]')).to_be_hidden()
    unavailable = False
    button(partner,"Обновить журнал").click()
    expect(partner.get_by_label("Сумма на сегодня")).to_have_value("")
    result = calculate(partner,"10")
    expect(result.get_by_text("Не хватает по сценарию",exact=True)).to_be_visible()
    expect(result.get_by_text("39,55 ₽",exact=True)).to_be_visible()

    if author.get_by_label("Аккаунт и настройки").count():
        author.get_by_label("Аккаунт и настройки").click()
    button(author,"Выйти").click()
    signin(author,"beta")
    forecast(author)
    expect(author.get_by_label("Сумма на сегодня")).to_have_value("")
    result = calculate(author)
    expect(result.get_by_text("66,90 ₽",exact=True)).to_be_visible()
    assert not page_errors and not remote, (page_errors,remote)
    ca.close()
    cb.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    root = Path(os.getenv("WE_TEST_SITE_DIR",root)).resolve()
    handler = functools.partial(Handler,directory=root)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        executable = os.getenv("CHROMIUM_PATH")
        if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
            executable = shutil.which("chromium")
        browser = pw.chromium.launch(executable_path=executable)
        try:
            verify(browser,f"http://127.0.0.1:{server.server_port}/")
            print("PASS: secure forecast, scoped synthetic accounts, exact cross-month scenario, recovery, 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
