"""Проверка переводов через интерфейс: два изолированных профиля, подставной API."""
import functools
import http.server
import json
import os
import shutil
import threading
from pathlib import Path
from urllib.parse import urlparse
from uuid import UUID

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, base):
    money = [
        {"id":"author-funds","owner":"author","scope":"personal","kind":"income","title":"Ранее получено",
         "date":"2026-01-01","amount":3300,"wallet_id":"cash"},
        {"id":"shared-funds","owner":"author","scope":"shared","kind":"income","title":"Общее пополнение",
         "date":"2026-01-01","amount":10000,"wallet_id":"house"},
    ]
    wallets = [
        {"id":"cash","owner":"author","scope":"personal","name":"Личные наличные","kind":"cash","archived_at":None},
        {"id":"reserve","owner":"author","scope":"personal","name":"Личный резерв","kind":"card","archived_at":None},
        {"id":"archived","owner":"author","scope":"personal","name":"Архивный личный","kind":"cash","archived_at":"2026-01-01"},
        {"id":"partner","owner":"partner","scope":"personal","name":"Личный счёт партнёра","kind":"card","archived_at":None},
        {"id":"house","owner":"author","scope":"shared","name":"Общий дом","kind":"card","archived_at":None},
        {"id":"groceries","owner":"partner","scope":"shared","name":"Общие покупки","kind":"cash","archived_at":None},
    ]
    records, sends, page_errors = {}, [], []
    drop_response, enabled, fail_after_confirmation, fail_refresh = True, True, False, False

    def route(request):
        nonlocal drop_response, fail_refresh
        req = request.request
        if not req.url.startswith(base):
            return request.abort()
        endpoint = urlparse(req.url).path
        if not endpoint.startswith(("/auth/", "/rest/")):
            return request.continue_()
        payload = req.post_data_json if req.post_data else {}
        status = 200
        if endpoint == "/auth/v1/token":
            email = payload["email"]
            actor = email.split("@")[0]
            assert actor in ("author", "partner")
            result = {"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                      "user":{"id":actor,"email":email,"email_confirmed_at":"2026-01-01T10:00:00Z"}}
        else:
            actor = req.headers["authorization"].removeprefix("Bearer ")
            name = endpoint.rsplit("/", 1)[1]
            readable = {w["id"]:w for w in wallets if w["scope"] == "shared" or w["owner"] == actor}
            if name == "we_client_features":
                result = {"wallets":True,"transfers":True}
            elif name == "we_pair_state":
                result = {"id":"pair","members":2}
            elif name == "we_entry_list":
                result = [e for e in money if e["scope"] == "shared" or e["owner"] == actor]
            elif name == "we_wallet_list":
                def balance(w):
                    ident = w["id"]
                    opening = sum(e["amount"] for e in money if e["wallet_id"] == ident)
                    movement = sum(t["amount"] * ((t["to_wallet_id"] == ident) - (t["from_wallet_id"] == ident))
                                   for t in records.values())
                    return str(opening + movement)
                result = [{**w,"balance":balance(w)} for w in readable.values()]
            elif not enabled and name.startswith("we_transfer_"):
                status, result = 404, {"code":"PGRST202","message":"Function missing"}
            elif name == "we_transfer_list":
                if fail_refresh:
                    fail_refresh = False
                    return request.fulfill(status=503,content_type="application/json",body="{}")
                result = [t for t in records.values() if t["scope"] == "shared" or t["owner"] == actor]
                if actor == "partner":
                    # Оборона в интерфейсе: событие со счетами вне читаемой области не рисуется.
                    result.append({"id":"outside","owner":"author","scope":"shared","kind":"transfer",
                                   "date":"2026-01-01","amount":77,"title":"Закрытая строка",
                                   "from_wallet_id":"cash","to_wallet_id":"reserve"})
            elif name == "we_transfer_create":
                ident = payload["p_id"]
                UUID(ident)
                sends.append((actor,payload))
                src, dst = readable[payload["p_from_wallet_id"]], readable[payload["p_to_wallet_id"]]
                assert src["id"] != dst["id"] and src["scope"] == dst["scope"]
                assert not src["archived_at"] and not dst["archived_at"]
                event = {k[2:]:v for k,v in payload.items()}
                event.update(owner=actor,scope=src["scope"],kind="transfer")
                if ident in records:
                    assert records[ident] == event
                else:
                    records[ident] = event
                result = records[ident]
                if drop_response:
                    drop_response = False
                    return request.abort()
                if fail_after_confirmation:
                    fail_refresh = True
            else:
                raise AssertionError("Unexpected RPC: " + name)
        request.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def signed_in(actor, width, theme):
        context = browser.new_context(viewport={"width":width,"height":790},is_mobile=True,has_touch=True,
                                      color_scheme=theme,service_workers="block")
        context.set_default_timeout(6000)
        context.route("**/*",route)
        page = context.new_page()
        page.on("pageerror",lambda error: page_errors.append(str(error)))
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base)
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        page.get_by_label("Электронная почта").fill(actor+"@example.test")
        page.get_by_label("Пароль").fill("synthetic-password")
        button(page,"Войти по почте").click()
        expect(page.locator(".sa-account-menu summary")).to_be_visible()
        return context,page

    def button(page, name):
        return page.get_by_role("button",name=name,exact=True)

    def history(page):
        button(page,"Счета").click()
        button(page,"Переводы между счетами").click()
        expect(page.get_by_role("heading",name="Переводы между счетами",exact=True)).to_be_focused()

    def select(page, name):
        return page.locator("select[name="+name+"]")

    ca, author = signed_in("author",320,"dark")
    cb, partner = signed_in("partner",390,"light")
    history(author)
    expect(author.get_by_text("Переводов пока нет.",exact=True)).to_be_visible()
    button(author,"Записать личный перевод").click()
    expect(select(author,"from_wallet_id")).to_be_focused()
    expect(select(author,"from_wallet_id").locator("option")).to_have_count(3)
    select(author,"from_wallet_id").select_option("cash")
    select(author,"to_wallet_id").select_option("cash")
    author.locator("[name=amount]").fill("50,00")
    author.locator("[name=title]").fill("Резерв <личный>")
    button(author,"Записать перевод").click()
    expect(author.get_by_role("alert")).to_contain_text("два разных активных счёта")
    assert not sends
    select(author,"to_wallet_id").select_option("reserve")
    button(author,"Записать перевод").click()
    expect(author.get_by_role("alert")).to_be_focused()
    expect(author.get_by_role("alert")).to_contain_text("тот же запрос")
    expect(author.locator("[name=amount]")).to_have_count(0)
    assert len(records) == len(sends) == 1
    button(author,"Повторить запись").press("Enter")
    expect(author.get_by_role("status")).to_be_focused()
    expect(author.get_by_role("status")).to_contain_text("Доходы и расходы не изменились")
    expect(author.get_by_text("Резерв <личный>",exact=True)).to_have_count(1)
    assert len(records) == 1 and len(sends) == 2 and sends[0] == sends[1]
    button(author,"Личные").click()
    expect(author.get_by_text("Ранее получено",exact=True)).to_be_visible()
    expect(author.get_by_text("Резерв <личный>",exact=True)).to_have_count(0)
    button(author,"Операции").click()
    expect(author.locator("section strong")).to_contain_text("33")
    button(author,"Счета").click()
    expect(author.locator("article").filter(has_text="Личные наличные")).to_contain_text("−17")
    expect(author.locator("article").filter(has_text="Личный резерв")).to_contain_text("50")

    history(partner)
    expect(partner.get_by_text("Резерв <личный>",exact=True)).to_have_count(0)
    expect(partner.get_by_text("Закрытая строка",exact=True)).to_have_count(0)
    expect(partner.get_by_text("Личные наличные",exact=True)).to_have_count(0)
    expect(button(partner,"Записать личный перевод")).to_have_count(0)
    button(partner,"Записать общий перевод").click()
    expect(select(partner,"from_wallet_id").locator("option")).to_have_count(3)
    select(partner,"from_wallet_id").select_option("house")
    select(partner,"to_wallet_id").select_option("groceries")
    partner.locator("[name=amount]").fill("12")
    fail_after_confirmation = True
    button(partner,"Записать перевод").click()
    expect(partner.get_by_role("alert")).to_contain_text("Перевод записан, но история не обновилась")
    expect(button(partner,"Повторить запись")).to_have_count(0)
    assert len(records) == 2 and len(sends) == 3
    button(partner,"Обновить").click()
    expect(partner.get_by_text("Общий дом → Общие покупки",exact=True)).to_be_visible()
    assert sends[-1][1]["p_title"] == ""
    history(author)
    expect(author.get_by_text("Общий дом → Общие покупки",exact=True)).to_be_visible()
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width

    enabled = False
    button(partner,"Обновить").click()
    expect(partner.get_by_role("alert")).to_contain_text("Переводы пока не подключены")
    expect(button(partner,"Записать общий перевод")).to_have_count(0)
    button(partner,"Счета").click()
    expect(partner.get_by_text("Общий дом",exact=True)).to_be_visible()
    assert not page_errors, page_errors
    ca.close()
    cb.close()


if __name__ == "__main__":
    base = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler,directory=base)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        executable = os.getenv("CHROMIUM_PATH")
        if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
            executable = shutil.which("chromium")
        browser = pw.chromium.launch(executable_path=executable)
        try:
            check(browser, f"http://127.0.0.1:{server.server_port}/")
            print("PASS: transfers with same-ID retry after lost reply, private/shared scope, separate activity; 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
