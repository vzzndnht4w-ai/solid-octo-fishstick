"""Проверка начального остатка и сверки в изолированных профилях Chromium."""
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
    account = [
        {"id":"own","owner":"author","scope":"personal","name":"Личный кошелёк","kind":"cash","archived_at":None},
        {"id":"shared","owner":"author","scope":"shared","name":"Общий счёт","kind":"card","archived_at":None},
        {"id":"archive","owner":"author","scope":"personal","name":"Архивный","kind":"cash","archived_at":"2026-01-01"},
        {"id":"partner","owner":"partner","scope":"personal","name":"Счёт партнёра","kind":"cash","archived_at":None},
    ]
    entry = {"id":"real-ledger-fixture","owner":"author","kind":"income","scope":"personal","title":"Доход без счёта",
             "date":"2026-01-01","amount":1070,"wallet_id":None}
    shared_entry = {**entry,"id":"shared-expense","kind":"expense","scope":"shared",
                    "title":"Общий расход","amount":315}
    balances = {"own":0,"partner":1300,"archive":500,"shared":3000}
    can_open = {"own"}
    written, sends, page_errors = {}, [], []
    drop_response, enabled = True, True

    def route(request):
        nonlocal drop_response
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
            visible = {w["id"]:w for w in account if w["scope"] == "shared" or w["owner"] == actor}
            if name == "we_client_features":
                result = {"wallets":True,"adjustments":enabled}
            elif name == "we_pair_state":
                result = {"id":"pair","members":2}
            elif name == "we_entry_list":
                result = [entry, shared_entry] if actor == "author" else [shared_entry]
            elif name == "we_wallet_list":
                result = [{**w,"balance":str(balances[w["id"]]),
                           **({"opening_available":w["id"] in can_open} if enabled else {})}
                          for w in visible.values()]
            elif name == "we_wallet_adjustments":
                result = [a for a in written.values() if a["owner"] == actor]
            elif name == "we_wallet_adjust":
                ident, wallet_id = payload["p_id"], payload["p_wallet_id"]
                UUID(ident)
                assert visible[wallet_id]["owner"] == actor and visible[wallet_id]["scope"] == "personal"
                assert not visible[wallet_id]["archived_at"] and isinstance(payload["p_target"], str)
                assert isinstance(payload["p_expected"], str)
                sends.append(payload)
                same = {k[2:]:v for k,v in payload.items()}
                if ident in written:
                    result = written[ident]
                    assert all(result[k] == v for k,v in same.items())
                elif balances[wallet_id] != int(payload["p_expected"]):
                    status, result = 409, {"code":"PT409","message":"Остаток изменился. Обновите счёт и проверьте сумму"}
                else:
                    if payload["p_kind"] == "opening":
                        assert wallet_id in can_open and balances[wallet_id] == 0
                    target = int(payload["p_target"])
                    result = {**same,"owner":actor,"created_at":"2026-01-01T10:00:00Z",
                              "amount":str(target-balances[wallet_id])}
                    balances[wallet_id] = target
                    written[ident] = result
                    can_open.discard(wallet_id)
                    if drop_response:
                        drop_response = False
                        return request.abort()
            else:
                raise AssertionError("Unexpected RPC: " + name)
        request.fulfill(status=status,content_type="application/json",body=json.dumps(result))

    def button(page, name):
        return page.get_by_role("button",name=name,exact=True)

    def signed_in(actor,width,theme):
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

    ca, author = signed_in("author",320,"dark")
    cb, partner = signed_in("partner",390,"light")
    for page,net in ((author,"10,70 ₽"),(partner,"0 ₽")):
        button(page,"Операции").click()
        card = page.get_by_role("region",name="Личные операции: доходы минус расходы")
        expect(card.locator("strong")).to_have_text(net)
        expect(card).to_contain_text("не остаток на счетах")
        button(page,"Общие").click()
        shared_card = page.get_by_role("region",name="Общие операции: доходы минус расходы")
        expect(shared_card.locator("strong")).to_have_text("−3,15 ₽")
        button(page,"Личные").click()
    button(author,"Счета").click()
    expect(author.get_by_text("Общий счёт",exact=True)).to_be_visible()
    expect(button(author,"Сверить остаток: Общий счёт")).to_have_count(0)
    expect(button(author,"Сверить остаток: Архивный")).to_have_count(0)
    button(author,"Задать начальный остаток: Личный кошелёк").click()
    expect(author.get_by_label("Фактический остаток, ₽")).to_be_focused()
    author.get_by_label("Фактический остаток, ₽").fill("12,34")
    author.get_by_label("Отрицательный остаток").check()
    author.get_by_label("Комментарий (необязательно)").fill("Старт")
    button(author,"Проверить остаток").click()
    expect(author.get_by_role("heading",name="Подтвердите начальный остаток")).to_be_focused()
    expect(author.locator(".sa-balance-preview")).to_contain_text("−12,34")
    assert not sends
    button(author,"Записать начальный остаток").click()
    expect(author.get_by_role("alert")).to_be_focused()
    expect(author.get_by_role("alert")).to_contain_text("тот же запрос")
    assert len(written) == 1
    button(author,"Повторить запись").press("Enter")
    expect(author.get_by_role("status")).to_contain_text("Начальный остаток записан")
    expect(author.locator("article").filter(has_text="Личный кошелёк")).to_contain_text("−12,34")
    assert len(written) == 1 and len(sends) == 2 and sends[0] == sends[1]

    button(author,"Сверить остаток: Личный кошелёк").click()
    author.get_by_label("Фактический остаток, ₽").fill("0")
    button(author,"Проверить остаток").click()
    expect(author.locator(".sa-balance-preview")).to_contain_text("+12,34")
    balances["own"] = -734  # В другом сеансе по счёту уже прошло движение.
    button(author,"Записать корректировку").click()
    expect(author.get_by_role("alert")).to_contain_text("подтвердите заново")
    expect(author.get_by_text("Личный кошелёк · Текущий остаток:",exact=False)).to_contain_text("−7,34")
    expect(author.get_by_label("Фактический остаток, ₽")).to_have_value("0")
    assert len(written) == 1 and len(sends) == 3
    button(author,"Проверить остаток").click()
    expect(author.locator(".sa-balance-preview")).to_contain_text("+7,34")
    button(author,"Записать корректировку").click()
    expect(author.get_by_role("status")).to_contain_text("Корректировка записана")
    assert sends[2]["p_id"] != sends[3]["p_id"] and sends[3]["p_expected"] == "-734"
    assert sends[3]["p_target"] == "0" and len(written) == 2 and balances["own"] == 0

    button(author,"Корректировки остатков").click()
    expect(author.get_by_role("heading",name="Корректировки остатков")).to_be_focused()
    expect(author.locator("article").filter(has_text="Сверка остатка")).to_contain_text("+7,34")
    expect(author.locator("article").filter(has_text="Начальный остаток")).to_contain_text("Старт")
    button(partner,"Счета").click()
    expect(partner.get_by_text("Личный кошелёк",exact=True)).to_have_count(0)
    expect(partner.locator("article").filter(has_text="Счёт партнёра")).to_contain_text("13 ₽")
    button(partner,"Корректировки остатков").click()
    expect(partner.get_by_text("Корректировок пока нет.",exact=True)).to_be_visible()
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width

    button(author,"Личные").click()
    expect(author.get_by_text("Доход без счёта",exact=True)).to_be_visible()
    button(author,"Операции").click()
    expect(author.locator("section strong")).to_contain_text("10,70")
    expect(author.get_by_text("Старт",exact=True)).to_have_count(0)
    enabled = False
    button(author,"Счета").click()
    expect(button(author,"Сверить остаток: Личный кошелёк")).to_have_count(0)
    expect(button(author,"Корректировки остатков")).to_have_count(0)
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
            print("PASS: opening, exact signed balance, same-ID retry, stale reapproval, private adjustment history; 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
