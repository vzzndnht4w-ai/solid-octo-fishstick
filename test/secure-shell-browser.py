"""Public web entry point. Localhost only, mocked accounts and test data."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import threading
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def snap(page, folder, name):
    page.evaluate("document.activeElement?.blur(); window.scrollTo(0, 0)")
    page.wait_for_function("window.scrollY === 0")
    page.screenshot(path=str(folder/name),full_page=False)


def check(browser, base, width, theme):
    ctx = browser.new_context(viewport={"width":width,"height":820},is_mobile=True,has_touch=True,
                              color_scheme=theme,reduced_motion="reduce",service_workers="block")
    ctx.set_default_timeout(5000)
    requested, bad, errors = [], [], []
    w_auth = dict(id="mine",owner="author",scope="personal",kind="card",balance="9500",name="Моя карта")
    w_other = dict(id="other",owner="partner",scope="personal",kind="card",balance="777777",name="Чужая карта")
    w_shared = dict(id="shared",owner="author",scope="shared",kind="card",balance="124866",name="Общий счёт")
    active = dict(actor=None)

    def serve(r):
        req = r.request
        if not req.url.startswith(base):
            bad.append(req.url)
            return r.abort()
        path = urlparse(req.url).path
        if path in ("/app.js","/store.js"):
            requested.append(path)
        if path == "/auth/v1/token":
            email = req.post_data_json["email"]
            actor = email.split("@")[0]
            active["actor"] = actor
            body = {"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                    "user":{"id":actor,"email":email,"email_confirmed_at":"2026-01-01T10:00:00Z"}}
        elif path == "/auth/v1/logout":
            body = {}
        elif path.startswith("/rest/v1/rpc/"):
            actor = req.headers["authorization"].removeprefix("Bearer ")
            assert actor == active["actor"]
            name = path.rsplit("/", 1)[1]
            if name == "we_pair_state":
                body = {"id":"pair","members":2}
            elif name == "we_entry_list":
                body = [] if actor == "author" else [
                    dict(id="sample",owner="partner",scope="personal",kind="income",title="Тестовый доход",
                         date="2026-01-01",amount=1300),
                    # Deliberately excessive fixture to test the client-side scope defense too.
                    dict(id="private",owner="author",scope="personal",kind="income",title="PRIVATE AUTHOR",
                         date="2026-01-02",amount=2000),
                ]
            elif name == "we_wallet_list":
                body = [w_auth,w_other,w_shared] if actor == "author" else [w_auth,w_shared]
            elif name == "we_client_features":
                body = {"wallets":True,"categories":True,"budgets":True}
            elif name in ("we_category_list","we_budget_list"):
                body = []
            else:
                raise AssertionError("Unexpected RPC: " + name)
        else:
            return r.continue_()
        r.fulfill(status=200,content_type="application/json",body=json.dumps(body))

    ctx.route("**/*",serve)
    page = ctx.new_page()
    page.on("pageerror",lambda e: errors.append(str(e)))
    page.add_init_script("""(() => {
      Object.defineProperty(window,'legacyReads',{value:[]});
      const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
      set.call(localStorage,'we-money-v1','synthetic legacy marker');
      Storage.prototype.getItem = function(key) {
        if (key === 'we-money-v1') window.legacyReads.push(key);
        return get.call(this,key);
      };
    })()""")
    page.goto(base+"?go=secureAccounts")
    page.get_by_label("URL проекта").fill(base.rstrip("/"))
    page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
    page.get_by_role("button",name="Сохранить настройки",exact=True).click()

    def login(actor):
        page.get_by_label("Электронная почта").fill(actor+"@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        page.get_by_role("button",name="Войти по почте",exact=True).click()
        expect(page.get_by_role("heading",name="Мы",exact=True)).to_be_focused()

    login("author")
    nav = page.get_by_role("navigation",name="Разделы")
    assert [b.get_attribute("aria-label") for b in nav.get_by_role("button").all()] == [
        "Главная","Операции","Добавить операцию","Счета","Планы"]
    expect(nav.get_by_role("button",name="Главная",exact=True)).to_have_attribute("aria-current","page")
    expect(page.get_by_role("heading",name="Личный баланс",exact=True)).to_be_visible()
    expect(page.locator(".sa-statement .bal")).to_have_text("95 ₽")
    page.get_by_role("button",name="Общие",exact=True).click()
    expect(page.get_by_role("heading",name="Общий баланс",exact=True)).to_be_visible()
    expect(page.locator(".sa-statement .bal")).to_contain_text("248,66")
    expect(page.get_by_role("heading",name="С чего начнём?")).to_be_visible()
    expect(page.get_by_role("button",name="Разделить покупку")).to_have_count(0)
    expect(page.get_by_text("Запись увидите вы и партнёр.",exact=False)).to_be_visible()
    hero = page.locator(".sa-statement")
    scope_selector = page.get_by_role("group",name="Область учёта")
    assert hero.bounding_box()["y"] < scope_selector.bounding_box()["y"]
    expect(hero.get_by_text("1 248,66 ₽",exact=True)).to_have_count(1)
    home_colours = page.locator(".sa-statement").evaluate("""el => {
      const css = getComputedStyle(el);
      const rub = getComputedStyle(el.querySelector('.bal'));
      return [css.backgroundColor,rub.fontFamily];
    }""")
    assert "Georgia" in home_colours[1]
    assert home_colours[0] == ("rgb(87, 44, 56)" if theme == "dark" else "rgb(101, 38, 56)")
    if os.environ.get("WE_SHELL_SNAPSHOTS"):
        snap(page,Path(os.environ["WE_SHELL_SNAPSHOTS"]),f"secure-home-{width}-{theme}.png")

    page.get_by_role("button",name="Скрыть остатки").press("Enter")
    expect(page.locator(".sa-statement")).not_to_contain_text("248,66")
    expect(page.get_by_role("button",name="Показать остатки")).to_be_focused()
    page.get_by_role("button",name="Показать остатки").press("Enter")
    expect(page.locator(".sa-statement .bal")).to_contain_text("248,66")
    page.get_by_role("button",name="Записать доход").click()
    expect(page.get_by_role("combobox",name="Тип",exact=True)).to_have_value("income")
    expect(nav).to_be_hidden()
    page.get_by_role("button",name="Отмена",exact=True).press("Enter")
    expect(nav.get_by_role("button",name="Добавить операцию")).to_be_focused()

    nav.get_by_role("button",name="Планы",exact=True).click()
    expect(page.get_by_role("heading",name="Планы",exact=True)).to_be_focused()
    expect(page.get_by_role("heading",name="На месяц",exact=True)).to_be_visible()
    expect(page.get_by_role("heading",name="Вместе",exact=True)).to_be_visible()
    expect(page.get_by_role("heading",name="Отчёты",exact=True)).to_be_visible()
    expect(page.get_by_text("Календарь платежей",exact=True)).to_be_visible()
    expect(page.get_by_role("button",name="Календарь платежей",exact=True)).to_be_disabled()
    expect(page.get_by_role("button",name="Регулярные платежи",exact=True)).to_be_disabled()
    expect(page.get_by_role("button",name="Цели",exact=True)).to_be_disabled()
    expect(page.get_by_role("button",name="Календарь платежей",exact=True)).to_have_accessible_description(
        "Предстоящие списания и подписки · Пока недоступно")
    if os.environ.get("WE_SHELL_SNAPSHOTS"):
        snap(page,Path(os.environ["WE_SHELL_SNAPSHOTS"]),f"secure-plans-{width}-{theme}.png")
    page.get_by_role("button",name="Бюджеты",exact=True).click()
    expect(page.get_by_role("heading",name="Бюджеты",exact=True)).to_be_focused()
    expect(nav.get_by_role("button",name="Планы",exact=True)).to_have_attribute("aria-current","page")
    page.get_by_role("button",name="К планам",exact=True).click()
    expect(page.get_by_role("button",name="Бюджеты",exact=True)).to_be_focused()

    nav.get_by_role("button",name="Счета",exact=True).click()
    expect(page.get_by_role("heading",name="Счета и кошельки",exact=True)).to_be_focused()
    nav.get_by_role("button",name="Операции",exact=True).click()
    expect(page.get_by_role("heading",name="Операции",exact=True)).to_be_focused()
    page.get_by_role("button",name="Поиск и фильтры",exact=True).click()
    expect(page.get_by_role("heading",name="Поиск операций",exact=True)).to_be_focused()
    page.get_by_role("button",name="К списку операций",exact=True).click()
    expect(page.get_by_role("button",name="Поиск и фильтры",exact=True)).to_be_focused()

    menu = page.locator(".sa-account-menu summary")
    menu.press("Enter")
    expect(page.get_by_text("author@example.test",exact=True)).to_be_visible()
    page.get_by_role("button",name="Выйти",exact=True).press("Escape")
    expect(menu).to_be_focused()
    expect(page.get_by_text("author@example.test",exact=True)).to_be_hidden()
    menu.press("Enter")
    page.get_by_role("button",name="Выйти",exact=True).click()
    expect(nav).to_be_hidden()
    login("partner")
    expect(page.get_by_text("Тестовый доход",exact=True)).to_be_visible()
    expect(page.get_by_text("PRIVATE AUTHOR",exact=True)).to_have_count(0)
    expect(page.get_by_text("В этом разделе пока нет подтверждённых остатков.",exact=True)).to_be_visible()
    expect(page.locator(".sa-statement")).to_have_count(0)
    expect(page.get_by_role("heading",name="Личный баланс",exact=True)).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth") == width
    assert page.evaluate("window.legacyReads") == []
    assert not errors and not requested and not bad, (errors,requested,bad)
    ctx.close()


def legacy_reference(browser, base, width, theme, folder):
    ctx = browser.new_context(viewport={"width":width,"height":820},is_mobile=True,has_touch=True,
                              color_scheme=theme,reduced_motion="reduce",service_workers="block")
    ctx.route("**/*",lambda r:r.continue_() if r.request.url.startswith(base) else r.abort())
    page = ctx.new_page()
    page.goto(base+"?legacy=1")
    page.evaluate("""async () => {
        const {store} = await import('./store.js');
        store.mutate(s=>{s.viewer='max';s.settings.onboarded=true;s.txs=[];});
    }""")
    page.locator("[data-eye]").wait_for()
    snap(page,folder,f"legacy-home-{width}-{theme}.png")
    page.locator("[data-tab=plans]").click()
    page.get_by_role("heading",name="На месяц",exact=True).wait_for()
    snap(page,folder,f"legacy-plans-{width}-{theme}.png")
    ctx.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    folder = Path(os.environ["WE_SHELL_SNAPSHOTS"]) if os.environ.get("WE_SHELL_SNAPSHOTS") else None
    if folder:
        folder.mkdir(parents=True,exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=root)) as server,sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser = pw.chromium.launch(executable_path=None if os.environ.get("WE_USE_PLAYWRIGHT_CHROMIUM") else shutil.which("chromium"))
        try:
            base = f"http://127.0.0.1:{server.server_port}/"
            for width,theme in [(320,"dark"),(390,"light")]:
                if folder:
                    legacy_reference(browser,base,width,theme,folder)
                check(browser,base,width,theme)
            print("PASS: existing-style shell, two synthetic accounts, no legacy mount; 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
