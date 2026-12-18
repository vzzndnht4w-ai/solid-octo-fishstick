"""Secure web analytics and monthly stories through the real PWA entrypoint; an isolated synthetic RPC fixture."""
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
        entry("a2b","alpha","2027-01-01","Автор сопоставимый расход",400),
        entry("old1","alpha","2026-01-01","Январь прошлого года",750),
        entry("old2","alpha","2026-02-01","Февраль прошлого года",500),
        entry("oldfuture","alpha","2026-02-02","За границей сравнения",100000),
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
    hold_for, pending = set(), {}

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
            if name == "we_entry_list" and actor in hold_for:
                hold_for.remove(actor)
                pending[actor] = route
                return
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
        page.add_init_script("""window.reportShareCalls = 0;
          navigator.share = () => { window.reportShareCalls++; return Promise.resolve(); };
          navigator.canShare = () => true;
          navigator.clipboard.writeText = () => { window.reportShareCalls++; return Promise.resolve(); };""")
        page.on("pageerror",lambda error: page_errors.append(str(error)))
        page.clock.set_fixed_time(datetime(2027,2,1,12,tzinfo=timezone.utc))
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base.rstrip("/"))
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        signin(page,actor)
        return ctx,page

    def launch(page, name):
        button(page,"Планы").click()
        button(page,name).press("Enter")
        expect(page.get_by_role("heading",name=name,exact=True)).to_be_focused()

    def compare(page, period):
        return page.locator(f'[data-analysis-comparison="{period}"]')

    def close_story(page):
        page.locator("#sa-story-slide").press("Escape")
        expect(button(page,"Итоги месяца в карточках")).to_be_focused()

    ca, author = connect("alpha",320,"dark")
    cb, partner = connect("beta",390,"light")
    launch(author,"Анализ расходов")
    expect(compare(author,"month").get_by_text("20,26 ₽",exact=True)).to_be_visible()
    expect(compare(author,"month").get_by_text("4 ₽",exact=True)).to_be_visible()
    expect(author.get_by_text("+16,26 ₽",exact=True)).to_be_visible()
    expect(compare(author,"year").get_by_text("37,76 ₽",exact=True)).to_be_visible()
    expect(compare(author,"year").get_by_text("12,50 ₽",exact=True)).to_be_visible()
    expect(author.get_by_text("+25,26 ₽",exact=True)).to_be_visible()
    expect(author.get_by_text("Автор расход: только в журнале",exact=True)).to_have_count(0)
    expect(author.get_by_text("Транспорт партнёра",exact=True)).to_have_count(0)
    button(author,"К отчёту с начала года").click()
    expect(author.get_by_role("heading",name="С начала года",exact=True)).to_be_focused()
    assert author.evaluate("document.documentElement.scrollWidth") == 320

    launch(partner,"Анализ расходов")
    expect(compare(partner,"month").get_by_text("33,10 ₽",exact=True)).to_be_visible()
    expect(partner.locator('[data-analysis-year-month="2027-01"]').get_by_text("Нет записей",exact=True)).to_be_visible()
    expect(compare(partner,"year").get_by_text("Нет записей",exact=True)).to_have_count(3)
    for page in (author,partner):
        button(page,"Общие").click()
        expect(page.get_by_text("Общие операции.",exact=False)).to_be_visible()
        expect(compare(page,"month").get_by_text("78 ₽",exact=True)).to_be_visible()
        expect(compare(page,"month").get_by_text("20,26 ₽",exact=True)).to_have_count(0)
        button(page,"Личные").click()
        expect(page.get_by_text("Личные операции.",exact=False)).to_be_visible()

    missing_entries = True
    button(partner,"Обновить отчёт").click()
    expect(partner.get_by_text("Суммы не рассчитаны.",exact=False)).to_be_visible()
    expect(compare(partner,"month")).to_have_count(0)
    missing_entries = False
    button(partner,"Обновить отчёт").click()
    expect(compare(partner,"month").get_by_text("33,10 ₽",exact=True)).to_be_visible()

    launch(author,"Итоги месяца в карточках")
    deck = author.locator('.pw-secure')
    expect(deck.get_by_role("progressbar")).to_have_attribute("aria-valuenow","1")
    assert not author.locator('[data-secure-dock]').is_visible()
    before = len(calls)
    deck.locator('#sa-story-slide').press("ArrowRight")
    expect(deck.get_by_role("heading",name="Ваш месяц в цифрах")).to_be_focused()
    expect(deck.get_by_text("79,74 ₽",exact=True)).to_be_visible()
    expect(deck.get_by_text("Автор доход: только в журнале",exact=True)).to_have_count(0)
    deck.locator('.pw-stage').dispatch_event("pointerdown",{"pointerId":1,"clientX":270,"clientY":200})
    deck.locator('.pw-stage').dispatch_event("pointerup",{"pointerId":1,"clientX":110,"clientY":201})
    expect(deck.get_by_role("heading",name="В сравнении с прошлым месяцем")).to_be_focused()
    expect(deck.get_by_text("выросли на 16,26 ₽",exact=False)).to_be_visible()
    button(author,"Дальше").press("Enter")
    expect(deck.get_by_role("heading",name="Расходы по дням недели")).to_be_focused()
    expect(deck.get_by_role("button",name="Поделиться",exact=False)).to_have_count(0)
    assert author.evaluate("document.documentElement.scrollWidth") == 320
    assert len(calls) == before
    close_story(author)

    launch(partner,"Итоги месяца в карточках")
    button(partner,"Предыдущий месяц").click()
    expect(partner.get_by_text("За этот месяц нет записей.",exact=False)).to_be_visible()
    expect(button(partner,"Дальше")).to_have_count(0)
    button(partner,"Следующий месяц").click()
    button(partner,"Общие").click()
    expect(partner.get_by_text("Общие ·",exact=False)).to_be_visible()
    button(partner,"Дальше").click()
    expect(partner.locator('.pw-secure').get_by_text("78 ₽",exact=True)).to_be_visible()
    expect(partner.locator('.pw-secure').get_by_text("47,90 ₽",exact=True)).to_have_count(0)
    assert partner.evaluate("document.documentElement.scrollWidth") == 390
    close_story(partner)
    def delayed(page, actor, action):
        hold_for.add(actor)
        action()
        for _ in range(60):
            if actor in pending:
                return pending.pop(actor)
            page.wait_for_timeout(30)
        raise AssertionError(("No delayed journal call",actor,calls))

    def reply(page, route, payload, status=200):
        with page.expect_response(lambda response: response.url.endswith("/we_entry_list")):
            route.fulfill(status=status,content_type="application/json",body=json.dumps(payload))
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

    # An awaited analysis read must not own the dock, scroll, or focus after navigation.
    author.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
    author.wait_for_function("window.scrollY > 50")
    old_analysis = delayed(author,"alpha",lambda: button(author,"Анализ расходов").click())
    expect(author.get_by_role("heading",name="Анализ расходов",exact=True)).to_be_focused()
    author.wait_for_function("window.scrollY < 2")
    expect(author.locator('[data-secure-dock]').get_by_role("button",name="Операции",exact=True)).to_be_enabled()
    button(author,"Операции").click()
    expect(author.get_by_role("heading",name="Операции",exact=True)).to_be_focused()
    reply(author,old_analysis,{"message":"Устаревший ответ анализа"},status=503)
    expect(author.get_by_role("heading",name="Операции",exact=True)).to_be_focused()
    expect(author.locator('#view [role="alert"]')).to_be_empty()

    # A slow deck request cannot cover a newer report with its full-screen curtain.
    button(author,"Планы").click()
    old_deck = delayed(author,"alpha",lambda: button(author,"Итоги месяца в карточках").click())
    expect(author.locator('[data-secure-dock]')).to_be_visible()
    button(author,"К планам").click()
    expect(button(author,"Итоги месяца в карточках")).to_be_focused()
    button(author,"Анализ расходов").click()
    expect(compare(author,"month").get_by_text("20,26 ₽",exact=True)).to_be_visible()
    reply(author,old_deck,[entry("old","alpha","2027-02-01","Устаревшие числа",765432)])
    expect(author.locator('.pw-secure')).to_have_count(0)
    expect(author.get_by_role("heading",name="Анализ расходов",exact=True)).to_be_focused()

    # When a user switches scope again, neither its old data nor the old focus reappears.
    old_shared = delayed(author,"alpha",lambda: button(author,"Общие").click())
    expect(button(author,"Общие")).to_have_attribute("aria-pressed","true")
    button(author,"Личные").click()
    expect(compare(author,"month").get_by_text("20,26 ₽",exact=True)).to_be_visible()
    reply(author,old_shared,[e for e in entries if e["scope"] == "shared"])
    expect(button(author,"Личные")).to_have_attribute("aria-pressed","true")
    expect(compare(author,"month").get_by_text("78 ₽",exact=True)).to_have_count(0)
    assert author.evaluate("document.documentElement.scrollWidth") == 320
    assert not pending and not hold_for
    assert not author.evaluate("window.reportShareCalls") and not partner.evaluate("window.reportShareCalls")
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
            print("PASS: secure analyses and private story, month/YTD comparisons, 2 mock accounts, no data sent, 320 and 390")
        finally:
            browser.close()
            server.shutdown()
