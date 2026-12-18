"""Два синтетических входа через настоящий экран веб-приложения, подставные RPC."""
import functools
import http.server
import json
import os
import shutil
import threading
import uuid
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, base):
    goals = {}
    ready = True
    advertised = False
    goal_calls = []
    page_errors = []

    def route(request):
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
            if name == "we_client_features":
                result = {"wallets":True,"categories":True,"budgets":True,"transfers":True,
                          "adjustments":True,"goals":advertised,"schedules":True,"purchase_plans":True,"financial-date":True,"challenges":True}
            elif name == "we_pair_state":
                result = {"id":"pair","members":2}
            elif name in ("we_entry_list", "we_wallet_list", "we_category_list"):
                result = []
            elif name == "we_goal_list":
                goal_calls.append(actor)
                if ready:
                    result = [g for g in goals.values() if g["scope"] == "shared" or g["owner"] == actor]
                else:
                    status, result = 404, {"code":"PGRST202","message":"Function missing"}
            elif name == "we_goal_save":
                ident = payload["p_id"]
                prev = goals.get(ident)
                assert not prev or (prev["owner"] == actor and not prev["archived"]
                                    and prev["revision"] == payload["p_expected"])
                goals[ident] = {key:payload["p_"+key] for key in ("id","scope","name","target","deadline")}
                goals[ident].update(owner=actor, archived=False, revision=str(uuid.uuid4()))
                result = ident
            elif name == "we_goal_set_archived":
                g = goals[payload["p_id"]]
                assert g["owner"] == actor and g["revision"] == payload["p_expected"]
                g.update(archived=payload["p_archived"],revision=str(uuid.uuid4()))
                result = g["id"]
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
        expect(button(page,"Планы")).to_be_visible()
        return context,page

    def check_optional(page):
        menu = page.locator('.sa-account-menu')
        if not menu.evaluate('(e) => e.open'):
            menu.locator('summary').click()
        retry=button(page,"Проверить дополнительные разделы")
        retry.click()
        expect(retry).to_be_hidden()
        menu.locator('summary').click()

    def open_goals(page):
        button(page,"Планы").click()
        button(page,"Цели").click()
        expect(page.get_by_role("heading",name="Цели накопления",exact=True)).to_be_focused()

    def create(page,name,target):
        button(page,"Новая цель").click()
        expect(page.get_by_label("Название цели")).to_be_focused()
        page.get_by_label("Название цели").fill(name)
        page.get_by_label("Целевая сумма, ₽").fill(target)
        button(page,"Сохранить цель").click()
        expect(page.get_by_text(name,exact=True)).to_be_visible()

    ca, author = signed_in("author",320,"dark")
    button(author,"Планы").click()
    expect(button(author,"Цели")).to_be_disabled()
    expect(author.locator("[data-secure-features]")).to_contain_text("Пока недоступны: Цели")
    expect(button(author,"Добавить операцию")).to_be_enabled()
    assert not goal_calls
    advertised = True
    check_optional(author)
    expect(button(author,"Цели")).to_be_enabled()
    cb, partner = signed_in("partner",390,"light")
    open_goals(author)
    create(author,"Личная копилка","90071992547409,93")
    assert any(g["target"] == "9007199254740993" for g in goals.values())
    button(author,"Общие").click()
    create(author,"Отпуск","102,05")
    open_goals(partner)
    expect(partner.get_by_text("Личная копилка",exact=True)).to_have_count(0)
    button(partner,"Общие").click()
    expect(partner.get_by_text("Отпуск",exact=True)).to_be_visible()
    expect(button(partner,"Изменить цель: Отпуск")).to_have_count(0)
    expect(button(partner,"В архив: Отпуск")).to_have_count(0)
    button(author,"Изменить цель: Отпуск").click()
    author.get_by_label("Название цели").fill("Поездка")
    button(author,"Сохранить цель").click()
    button(author,"В архив: Поездка").click()
    expect(author.get_by_role("region",name="Архив целей")).to_contain_text("Поездка")
    button(author,"Из архива: Поездка").click()
    expect(button(author,"Изменить цель: Поездка")).to_be_visible()
    for page,width in ((author,320),(partner,390)):
        assert page.evaluate("document.documentElement.scrollWidth") == width
    ready = False
    button(partner,"Обновить").click()
    expect(partner.get_by_text("Цели пока не подключены.",exact=False)).to_be_visible()
    expect(button(partner,"Новая цель")).to_have_count(0)
    expect(partner.locator("[data-secure-features]")).to_contain_text("Пока недоступны: Цели")
    advertised = False
    previous = len(goal_calls)
    button(partner,"Обновить").click()
    expect(partner.get_by_role("status")).to_be_focused()
    assert len(goal_calls) == previous
    button(partner,"К планам").click()
    expect(button(partner,"Цели")).to_be_disabled()
    expect(partner.get_by_role("heading",name="Планы",exact=True)).to_be_focused()
    advertised = ready = True
    check_optional(partner)
    expect(button(partner,"Цели")).to_be_enabled()
    open_goals(partner)
    button(partner,"К планам").click()
    expect(button(partner,"Цели")).to_be_focused()
    assert not page_errors, page_errors
    ca.close()
    cb.close()


def main():
    directory = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler, directory=directory)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        path = os.getenv("CHROMIUM_PATH")
        if not path and os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM") != "1":
            path = shutil.which("chromium") or shutil.which("google-chrome")
        browser = p.chromium.launch(executable_path=path)
        check(browser, f"http://127.0.0.1:{server.server_port}/")
        browser.close()
        server.shutdown()
    print("PASS: synthetic two-account goal plans, lifecycle and missing API, 320 dark / 390 light")


if __name__ == "__main__":
    main()
