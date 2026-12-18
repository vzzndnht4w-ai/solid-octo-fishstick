"""Secure web reports through the real PWA entrypoint; an isolated synthetic RPC fixture."""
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


def entry(ident, actor, date, title, amount, *, scope="personal", kind="expense", category=None):
    return dict(id=ident,owner=actor,scope=scope,kind=kind,title=title,date=date,amount=amount,category_id=category)


def verify(browser, base):
    entries = [
        entry("a0","alpha","2027-02-01","Автор доход: только в журнале",10000,kind="income"),
        entry("a1","alpha","2027-02-01","Автор расход: только в журнале",2026,category="home"),
        entry("a2","alpha","2027-01-31","Автор прошлый расход",1350),
        entry("a3","alpha","2027-02-02","Автор будущий расход",96000,category="home"),
        entry("b0","beta","2027-02-01","Доход партнёра",8100,kind="income"),
        entry("b1","beta","2027-02-01","Личный расход партнёра",3310,category="bike"),
        entry("s1","alpha","2027-02-01","Общий доход автора",12550,scope="shared",kind="income"),
        entry("s2","beta","2027-02-01","Общий расход партнёра",4750,scope="shared",category="pair"),
    ]
    categories = [
        dict(id="home",owner="alpha",scope="personal",kind="expense",name="Хозяйство <тест>",archived_at="2027-02-01"),
        dict(id="bike",owner="beta",scope="personal",kind="expense",name="Транспорт партнёра"),
        dict(id="pair",owner="beta",scope="shared",kind="expense",name="Общая категория"),
    ]
    calls, page_errors, remote = [], [], []
    missing_catalog = missing_entries = False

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
                result = {"wallets":True,"categories":True}
            elif name == "we_wallet_list":
                result = []
            elif name == "we_pair_state":
                result = {"id": "pair", "members": 2}
            elif name == "we_entry_list" and not missing_entries:
                result = [e for e in entries if e["owner"] == actor or e["scope"] == "shared"]
            elif name == "we_category_list" and not missing_catalog:
                result = [c for c in categories if c["owner"] == actor or c["scope"] == "shared"]
            elif name in ("we_entry_list","we_category_list"):
                status, result = 503, {"message": "Fixture temporarily unavailable"}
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
        page.clock.set_fixed_time(datetime(2027,2,1,12,tzinfo=timezone.utc))
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base.rstrip("/"))
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        signin(page,actor)
        return ctx,page

    def reports(page):
        button(page,"Планы").click()
        button(page,"Итоги").press("Enter")
        expect(page.get_by_role("heading",name="Итоги",exact=True)).to_be_focused()
        return page.locator('[data-report-totals]')

    def categories_card(page):
        return page.locator('[data-report-categories]')

    ca, author = connect("alpha",320,"dark")
    cb, partner = connect("beta",390,"light")
    total = reports(author)
    expect(total.get_by_text("79,74 ₽",exact=True)).to_be_visible()
    expect(button(author,"Следующий месяц")).to_be_disabled()
    expect(categories_card(author).get_by_text("Хозяйство <тест> · В архиве",exact=True)).to_be_visible()
    expect(author.get_by_text("Автор расход: только в журнале",exact=True)).to_have_count(0)
    expect(author.get_by_text("Транспорт партнёра",exact=True)).to_have_count(0)
    author.get_by_text("Точные суммы по дням",exact=True).click()
    exact_day = author.get_by_role("table",name="Точные суммы по дням",exact=True)
    expect(exact_day.get_by_text("20,26 ₽",exact=True)).to_be_visible()
    assert exact_day.locator('tbody tr').count() == 1
    assert exact_day.locator('time[datetime="2027-02-02"]').count() == 0
    author.get_by_text("Точные суммы по месяцам",exact=True).click()
    exact_month = author.get_by_role("table",name="Точные суммы по месяцам",exact=True)
    expect(exact_month.locator('time[datetime="2027-01"]')).to_be_visible()
    assert exact_month.locator('tbody tr').count() == 6
    assert author.evaluate("document.documentElement.scrollWidth") == 320
    before = len(calls)
    button(author,"Предыдущий месяц").press("Enter")
    expect(author.locator('#sa-report-month')).to_be_focused()
    expect(total.get_by_text("−13,50 ₽",exact=True)).to_be_visible()
    expect(categories_card(author).get_by_text("Без категории",exact=True)).to_be_visible()
    button(author,"Следующий месяц").click()
    expect(total.get_by_text("79,74 ₽",exact=True)).to_be_visible()
    assert len(calls) == before
    button(author,"К планам").click()
    expect(button(author,"Итоги")).to_be_focused()

    total = reports(partner)
    expect(total.get_by_text("47,90 ₽",exact=True)).to_be_visible()
    expect(categories_card(partner).get_by_text("Транспорт партнёра",exact=True)).to_be_visible()
    expect(partner.get_by_text("Хозяйство <тест>",exact=False)).to_have_count(0)

    for page,width in ((author,320),(partner,390)):
        button(page,"Главная").click()
        button(page,"Общие").click()
        expect(button(page,"Общие")).to_have_attribute("aria-pressed","true")
        total = reports(page)
        expect(total.get_by_text("78 ₽",exact=True)).to_be_visible()
        expect(categories_card(page).get_by_text("Общая категория",exact=True)).to_be_visible()
        expect(page.get_by_text("Транспорт партнёра",exact=True)).to_have_count(0)
        expect(page.get_by_text("Хозяйство <тест>",exact=False)).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth") == width

    # Change authorized scope without leaving Reports; keyboard keeps focus on the new selection.
    button(author,"Личные").press("Enter")
    expect(button(author,"Личные")).to_be_focused()
    expect(button(author,"Личные")).to_have_attribute("aria-pressed","true")
    expect(author.get_by_role("heading",name="Итоги",exact=True)).to_be_visible()
    expect(author.locator('[data-report-totals]').get_by_text("79,74 ₽",exact=True)).to_be_visible()
    expect(categories_card(author).get_by_text("Общая категория",exact=True)).to_have_count(0)
    button(author,"Общие").click()
    expect(author.locator('[data-report-totals]').get_by_text("78 ₽",exact=True)).to_be_visible()

    missing_catalog = True
    button(partner,"Обновить отчёт").click()
    expect(partner.locator('[data-report-totals]').get_by_text("78 ₽",exact=True)).to_be_visible()
    expect(categories_card(partner).get_by_text("Категория недоступна",exact=True)).to_be_visible()
    expect(partner.locator("#view")).not_to_have_attribute("aria-busy","true")
    missing_entries = True
    button(partner,"Обновить отчёт").click()
    expect(partner.get_by_text("Итоги не рассчитаны.",exact=False)).to_be_visible()
    expect(partner.locator('[data-report-totals]')).to_have_count(0)
    missing_entries = missing_catalog = False
    button(partner,"Обновить отчёт").click()
    expect(categories_card(partner).get_by_text("Общая категория",exact=True)).to_be_visible()

    author.get_by_label("Аккаунт и настройки").click()
    button(author,"Выйти").click()
    expect(author.locator('[data-report-totals]')).to_have_count(0)
    signin(author,"beta")
    expect(reports(author).get_by_text("47,90 ₽",exact=True)).to_be_visible()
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
            print("PASS: secure reports, personal/shared scope, exact period totals, catalog and journal recovery, 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
