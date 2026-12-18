"""Web secure entry smoke. All accounts, journal and API replies are synthetic."""
import functools
import http.server
import json
import re
import os
import shutil
import threading
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def entry(ident, actor, title, *, scope="personal", date="2026-01-03",
          kind="expense", wallet=None, category=None):
    return dict(id=ident, owner=actor, title=title, scope=scope, date=date, kind=kind,
                amount=1200, wallet_id=wallet, category_id=category)


def check(browser, base):
    entries = [
        entry("a", "author", "Ёлка дома", wallet="card", category="house"),
        entry("b", "author", "Домашний доход", kind="income", date="2026-01-01"),
        entry("c", "partner", "Чек партнёра", wallet="other"),
        entry("s", "author", "Общая оплата автора", scope="shared", wallet="shared", category="pair"),
        entry("p", "partner", "Общая оплата партнёра", scope="shared", wallet="shared"),
    ] + [entry(f"extra{i}", "author", f"Давняя операция {i}", date="2025-01-01")
         for i in range(62)]
    wallets = [
        dict(id="card", owner="author", scope="personal", name="Карта <b>₽</b>",
             archived_at="2026-01-03"),
        dict(id="other", owner="partner", scope="personal", name="Счёт партнёра"),
        dict(id="shared", owner="partner", scope="shared", name="Общий счёт"),
    ]
    categories = [
        dict(id="house", owner="author", scope="personal", kind="expense", name="Дом"),
        dict(id="pair", owner="author", scope="shared", kind="expense", name="Общее"),
    ]
    calls, page_errors, remote = [], [], []
    missing_categories = False

    def route(request):
        req = request.request
        if not req.url.startswith(base):
            remote.append(req.url)
            return request.abort()
        endpoint = urlparse(req.url).path
        if not endpoint.startswith(("/auth/", "/rest/")):
            return request.continue_()
        status = 200
        if endpoint == "/auth/v1/token":
            email = req.post_data_json["email"]
            actor = email.split("@")[0]
            assert actor in ("author", "partner")
            result = {"access_token": actor, "refresh_token": "fixture", "expires_in": 3600,
                      "user": {"id": actor, "email": email, "email_confirmed_at": "2026-01-01T10:00:00Z"}}
        elif endpoint == "/auth/v1/logout":
            result = {}
        else:
            actor = req.headers["authorization"].removeprefix("Bearer ")
            assert actor in ("author", "partner")
            name = endpoint.rsplit("/", 1)[1]
            assert req.post_data_json == {}, (name, req.post_data_json)
            calls.append((actor, name))
            if name == "we_client_features":
                result = {"wallets":True,"categories":True}
            elif name == "we_pair_state":
                result = {"id": "pair", "members": 2}
            elif name == "we_entry_list":
                result = [e for e in entries if e["owner"] == actor or e["scope"] == "shared"]
            elif name == "we_wallet_list":
                result = [w for w in wallets if w["owner"] == actor or w["scope"] == "shared"]
            elif name == "we_category_list":
                if missing_categories:
                    status, result = 404, {"code":"PGRST202", "message":"Function missing"}
                else:
                    result = [c for c in categories if c["owner"] == actor or c["scope"] == "shared"]
            else:
                raise AssertionError("Unexpected RPC: " + name)
        request.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def button(page, name):
        return page.get_by_role("button", name=name, exact=True)

    def signin(page, actor):
        page.get_by_label("Электронная почта").fill(actor + "@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        button(page,"Войти по почте").click()
        expect(page.locator(".sa-account-menu summary")).to_be_visible()

    def screen(actor, width, theme):
        context = browser.new_context(viewport={"width":width,"height":800},is_mobile=True,
                                      has_touch=True,color_scheme=theme,service_workers="block")
        context.set_default_timeout(6000)
        context.route("**/*",route)
        page = context.new_page()
        page.on("pageerror",lambda error: page_errors.append(str(error)))
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base.rstrip("/"))
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        signin(page,actor)
        return context,page

    def open_search(page):
        if not button(page,"Поиск и фильтры").is_visible():
            button(page,"Операции").click()
        button(page,"Поиск и фильтры").click()
        expect(page.get_by_role("heading",name="Поиск операций")).to_be_focused()

    ca, author = screen("author",320,"dark")
    cb, partner = screen("partner",390,"light")
    open_search(author)
    expect(author.get_by_text("По загруженным операциям: личным.", exact=False)).to_be_visible()
    expect(author.locator("[data-history-count]")).to_have_text("Найдено: 64. Показано: 60.")
    button(author,"Показать ещё").click()
    expect(author.locator("[data-history-count]")).to_have_text("Найдено: 64. Показано: 64.")
    expect(author.locator("[data-history-results] article").nth(60)).to_be_focused()
    expect(author.locator('select[name="wallet"] option[value="card"]')).to_have_text("Карта <b>₽</b> · В архиве")
    expect(author.locator('select[name="wallet"] option[value="other"]')).to_have_count(0)
    expect(author.get_by_text("Чек партнёра",exact=True)).to_have_count(0)
    expect(author.locator('select[name="category"] option[value="house"]')).to_have_text("Дом")
    author.get_by_label("Название операции").fill("ДОМА  елка")
    author.get_by_label("С даты").fill("2026-01-03")
    author.get_by_label("По дату").fill("2026-01-03")
    author.get_by_label("Тип",exact=True).select_option("expense")
    author.get_by_label("Счёт",exact=True).select_option("card")
    author.get_by_label("Категория",exact=True).select_option("house")
    total = len(calls)
    button(author,"Найти").click()
    expect(author.get_by_text("Ёлка дома",exact=True)).to_be_visible()
    expect(author.locator("[data-history-results] article")).to_have_count(1)
    expect(author.get_by_text("Найдено: 1. Показано: 1.",exact=True)).to_be_visible()
    author.get_by_label("По дату").fill("2026-01-02")
    button(author,"Найти").click()
    expect(author.get_by_text("Дата начала должна быть не позже даты окончания.")).to_be_focused()
    button(author,"Сбросить фильтры").click()
    expect(author.get_by_label("Название операции")).to_be_focused()
    author.get_by_label("Название операции").fill("не совпадёт")
    author.get_by_label("Название операции").press("Enter")
    expect(author.get_by_text("Ничего не найдено. Измените или сбросьте фильтры.")).to_be_visible()
    button(author,"К списку операций").click()
    expect(button(author,"Поиск и фильтры")).to_be_focused()
    expect(author.get_by_text("Домашний доход",exact=True)).to_be_visible()
    assert len(calls) == total, calls[total:]

    open_search(partner)
    expect(partner.get_by_text("Чек партнёра",exact=True)).to_be_visible()
    expect(partner.get_by_text("Ёлка дома",exact=True)).to_have_count(0)
    expect(partner.locator('select[name="wallet"] option[value="card"]')).to_have_count(0)
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width
    button(partner,"Общие").click()
    missing_categories = True
    open_search(partner)
    expect(partner.get_by_text("По загруженным операциям: общим.",exact=False)).to_be_visible()
    expect(partner.get_by_text("Часть названий счетов или категорий недоступна.",exact=False)).to_be_visible()
    expect(partner.get_by_text("Общая оплата автора",exact=True)).to_be_visible()
    expect(partner.get_by_text("Общая оплата партнёра",exact=True)).to_be_visible()
    expect(partner.get_by_text("Чек партнёра",exact=True)).to_have_count(0)
    expect(partner.get_by_role("article").filter(has_text="Общая оплата автора")
           .get_by_role("button",name=re.compile(r"^Изменить: "))).to_have_count(0)
    edit = partner.get_by_role("button", name=re.compile(r"^Изменить: Общая оплата партнёра · "))
    expect(edit).to_be_visible()
    edit.press("Enter")
    expect(partner.get_by_label("Сумма, ₽")).to_be_focused()
    button(partner,"Отмена").press("Enter")
    expect(button(partner,"Поиск и фильтры")).to_be_focused()
    open_search(partner)
    assert partner.evaluate("document.documentElement.scrollWidth") == 390
    author.locator(".sa-account-menu summary").click()
    button(author,"Выйти").click()
    signin(author,"partner")
    open_search(author)
    expect(author.get_by_label("Название операции")).to_have_value("")
    expect(author.get_by_text("Чек партнёра",exact=True)).to_be_visible()
    expect(author.get_by_text("Ёлка дома",exact=True)).to_have_count(0)
    entries[:] = [e for e in entries if e["id"] != "c"]
    button(author,"К списку операций").click()
    button(author,"Обновить").click()
    expect(author.get_by_text("Здесь появятся доходы и расходы.")).to_be_visible()
    open_search(author)
    expect(author.get_by_text("Загруженных операций пока нет.")).to_be_visible()
    assert not page_errors and not remote, (page_errors,remote)
    ca.close()
    cb.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler,directory=root)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        executable = os.getenv("CHROMIUM_PATH")
        if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
            executable = shutil.which("chromium")
        browser = pw.chromium.launch(executable_path=executable)
        try:
            check(browser,f"http://127.0.0.1:{server.server_port}/")
            print("PASS: secure web history filters, 2 isolated mock accounts, 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
