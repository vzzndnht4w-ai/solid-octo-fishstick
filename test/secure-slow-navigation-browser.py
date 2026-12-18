"""Secure dock on slow/failing local RPCs. No production service or private data."""
import functools
import http.server
import os
import shutil
import threading
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(browser, base, width, theme):
    ctx = browser.new_context(viewport={"width": width, "height": 680}, is_mobile=True, has_touch=True,
                              color_scheme=theme, service_workers="block")
    ctx.set_default_timeout(6000)
    page = ctx.new_page()
    pending, held, calls, errors = {}, Counter(), Counter(), []
    page.on("pageerror", lambda error: errors.append(str(error)))
    features = {k: True for k in (
        "wallets", "transfers", "adjustments", "categories", "budgets", "goals", "schedules", "purchase_plans", "challenges")}
    personal = [{"scope":"personal","owner":"author","id":str(i),"date":"2026-03-01",
                 "kind":"expense","amount":4500,"title":f"Личный расход {i}"} for i in range(32)]
    shared = [{"scope":"shared","owner":"partner","id":"shared-one","date":"2026-03-01",
               "kind":"expense","amount":2500,"title":"Расход только общего журнала"}]
    pay = {"id":"calendar-one","owner":"author","scope":"personal","title":"Тестовый шаблон календаря",
           "amount":"1500","kind":"expense","start_date":"2026-03-01","cadence":"monthly",
           "paused":False,"subscription":False,"revision":"00000000-0000-0000-0000-000000000001"}

    def mock(route):
        req = route.request
        if not req.url.startswith(base):
            return route.abort()
        endpoint = urlparse(req.url).path
        if endpoint == "/auth/v1/token":
            return route.fulfill(json={"access_token":"author","refresh_token":"test","expires_in":3600,
                                       "user":{"id":"author","email":"author@example.test","email_confirmed_at":"2026-03-01"}})
        if endpoint == "/auth/v1/logout":
            return route.fulfill(json={})
        if not endpoint.startswith("/rest/v1/rpc/we_"):
            return route.continue_()
        name = endpoint.rsplit("/we_",1)[1]
        assert req.headers["authorization"] == "Bearer author"
        calls[name] += 1
        if held[name]:
            held[name] -= 1
            pending[(name,calls[name])] = route
            return
        results = {"client_features":features,"entry_list":personal+shared,"pair_state":{"id":"pair","members":2},
                   "wallet_list":[],"category_list":[],"goal_list":[],"schedule_list":[pay]}
        assert name in results, (name,calls)
        return route.fulfill(json=results[name])

    ctx.route("**/*",mock)

    def hold(name):
        held[name] += 1
        return name,calls[name]+held[name]

    def wait_pending(key):
        for _ in range(60):
            if key in pending:
                return
            page.wait_for_timeout(30)
        raise AssertionError(("request not started",key,calls))

    def release(key, payload, status=200):
        wait_pending(key)
        with page.expect_response(lambda response: response.url.endswith("/we_"+key[0])):
            pending.pop(key).fulfill(status=status,json=payload)
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

    def button(name):
        return page.get_by_role("button",name=name,exact=True)

    def heading(name):
        return page.get_by_role("heading",name=name,exact=True)

    def dock(name):
        return page.locator("#tabs").get_by_role("button",name=name,exact=True)

    def plan(name):
        return page.locator(".sa-plan-hub").get_by_role("button",name=name,exact=True)

    def goal(scope,title,ident):
        return {"id":ident,"owner":"author","scope":scope,"name":title,"target":"20000",
                "deadline":None,"revision":"00000000-0000-0000-0000-000000000002","archived":False}

    initial = hold("entry_list")
    page.goto(base+"?go=secureAccounts")
    page.get_by_label("URL проекта").fill(base)
    page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
    button("Сохранить настройки").click()
    page.get_by_label("Электронная почта").fill("author@example.test")
    page.get_by_label("Пароль").fill("synthetic-password")
    button("Войти по почте").click()
    expect(heading("Мы")).to_be_visible()
    expect(page.get_by_role("status")).to_contain_text("Загружаем операции")
    wait_pending(initial)
    dock("Планы").click()
    expect(heading("Планы")).to_be_focused()
    expect(dock("Планы")).to_have_attribute("aria-current","page")
    release(initial,[{**personal[0],"title":"Устаревший ответ журнала"}])
    expect(heading("Планы")).to_be_focused()
    expect(page.get_by_text("Устаревший ответ журнала")).to_have_count(0)

    bad_journal = hold("entry_list")
    dock("Операции").click()
    expect(heading("Операции")).to_be_focused()
    release(bad_journal,{"message":"Проверочный сбой журнала"},503)
    expect(page.get_by_role("alert")).to_have_text("Проверочный сбой журнала")
    button("Повторить загрузку").click()
    expect(page.get_by_text("Личный расход 31",exact=True)).to_be_visible()
    page.evaluate("window.scrollTo(0, 900)")
    page.wait_for_function("window.scrollY > 500")
    dock("Планы").click()
    expect(heading("Планы")).to_be_focused()
    page.wait_for_function("window.scrollY < 2")

    slow_features = hold("client_features")
    page.get_by_label("Аккаунт и настройки").click()
    button("Проверить дополнительные разделы").click()
    expect(button("Проверить дополнительные разделы")).to_be_disabled()
    wait_pending(slow_features)

    first_goal = hold("goal_list")
    plan("Цели").click()
    expect(heading("Цели накопления")).to_be_focused()
    expect(page.get_by_role("status")).to_have_text("Загружаем цели…")
    wait_pending(first_goal)
    newer_goal = hold("goal_list")
    button("Общие").click()
    expect(button("Общие")).to_have_attribute("aria-pressed","true")
    release(newer_goal,[goal("shared","Новая общая цель","new")])
    expect(page.get_by_text("Новая общая цель",exact=True)).to_be_visible()
    release(first_goal,[goal("personal","Старая личная цель","old")])
    release(slow_features,{**features,"financial-date":True})
    expect(page.get_by_text("Новая общая цель",exact=True)).to_be_visible()
    expect(page.get_by_text("Старая личная цель",exact=True)).to_have_count(0)
    expect(button("Общие")).to_have_attribute("aria-pressed","true")

    dock("Планы").click()
    expect(plan("Финансовое свидание")).to_be_enabled()
    first_schedule = hold("schedule_list")
    plan("Календарь платежей").click()
    expect(heading("Календарь платежей")).to_be_focused()
    expect(page.get_by_role("status")).to_have_text("Загружаем календарь…")
    release(first_schedule,{"message":"Проверочный сбой календаря"},503)
    expect(page.get_by_role("alert")).to_have_text("Проверочный сбой календаря")
    stale_schedule = hold("schedule_list")
    button("Обновить").click()
    wait_pending(stale_schedule)
    stale_wallet = hold("wallet_list")
    dock("Счета").click()
    expect(heading("Счета и кошельки")).to_be_focused()
    expect(page.get_by_role("status")).to_have_text("Загружаем счета…")
    wait_pending(stale_wallet)
    release(stale_schedule,[pay])
    expect(heading("Счета и кошельки")).to_be_focused()
    expect(page.get_by_text("Тестовый шаблон календаря",exact=True)).to_have_count(0)
    dock("Планы").click()
    release(stale_wallet,[],503)
    expect(heading("Планы")).to_be_focused()
    expect(page.locator("#view [role=alert]")).to_be_empty()
    plan("Регулярные платежи").click()
    expect(page.get_by_text("Тестовый шаблон календаря",exact=True)).to_be_visible()

    slow_category = hold("category_list")
    dock("Добавить операцию").click()
    expect(heading("Личная операция")).to_be_focused()
    expect(page.get_by_role("status")).to_have_text("Загружаем счета и категории…")
    wait_pending(slow_category)
    dock("Планы").click()
    release(slow_category,[])
    expect(heading("Планы")).to_be_focused()
    expect(page.locator("form[data-form=save]")).to_have_count(0)

    plan("Цели").click()
    button("Новая цель").click()
    page.get_by_label("Название цели").fill("Проверка одной записи")
    page.get_by_label("Целевая сумма, ₽").fill("250")
    saving = hold("goal_save")
    button("Сохранить цель").click()
    wait_pending(saving)
    # A slow mutation is not preempted or duplicated.
    dock("Операции").click()
    expect(page.get_by_role("status")).to_contain_text("Завершаем текущее действие")
    expect(heading("Новая цель")).to_be_visible()
    button("Сохранить цель").click()
    assert calls["goal_save"] == 1
    release(saving,{})
    expect(page.get_by_role("status")).to_have_text("Цель сохранена.")
    dock("Операции").click()
    expect(heading("Операции")).to_be_focused()
    expect(dock("Операции")).to_have_attribute("aria-current","page")
    assert not errors and not pending, (errors,pending)
    ctx.close()


if __name__ == "__main__":
    root = Path(os.getenv("WE_TEST_SITE_DIR",Path(__file__).resolve().parents[1])).resolve()
    handler = functools.partial(Handler,directory=root)
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        executable = os.getenv("CHROMIUM_PATH")
        if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
            executable = shutil.which("chromium")
        browser = pw.chromium.launch(executable_path=executable)
        try:
            for width,theme in ((320,"dark"),(390,"light")):
                check(browser,f"http://127.0.0.1:{server.server_port}/",width,theme)
            print("PASS: delayed and failed secure reads, no stale redraws, scroll/focus and single pending mutation")
        finally:
            browser.close()
            server.shutdown()
