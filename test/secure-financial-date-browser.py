"""Public entry and integrated Plans slot; isolated mock RPCs, no real notes."""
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


def check(browser, base):
    token = "1" * 64
    calls, remote, errors, writes = [], [], [], []
    dates, notes = {}, {}
    moved = False
    lose = True

    def route(r):
        nonlocal lose
        if not r.request.url.startswith(base):
            remote.append(r.request.url)
            return r.abort()
        path = urlparse(r.request.url).path
        if path in ("/app.js","/store.js"):
            raise AssertionError("Legacy module requested in secure view")
        status = 200
        if path == "/auth/v1/token":
            email = r.request.post_data_json["email"]
            actor = email.split("@")[0]
            assert actor in ("host","partner","outside")
            body = {"access_token":actor,"refresh_token":"fixture","expires_in":3600,
                    "user":{"id":actor,"email":email,"email_confirmed_at":"2026-01-01T10:00:00Z"}}
        elif path.startswith("/rest/v1/rpc/"):
            actor = r.request.headers["authorization"].removeprefix("Bearer ")
            name = path.rsplit("/", 1)[1]
            args = r.request.post_data_json
            calls.append((actor,name))
            ptoken = token if actor != "outside" and not moved else None
            if name == "we_pair_state":
                body = {"id":"pair","members":2} if ptoken else None
            elif name == "we_entry_list":
                body = []
            elif name == "we_client_features":
                body = {"financial-date":True}
            elif name == "we_financial_date_list":
                out = []
                if ptoken:
                    for m in dates.values():
                        own = notes.get((m["id"],actor))
                        other = notes.get((m["id"],"host" if actor=="partner" else "partner"))
                        row = {**m,"own":m["owner"]==actor,"mine":own,"partner_ready":other is not None,
                               "partner":{k:other[k] for k in ("answer","thanks")} if own and other else None}
                        row.pop("owner")
                        out.append(row)
                body = {"pair_version":ptoken,"meetings":out}
            elif name == "we_financial_date_save":
                assert actor == "host" and args["p_pair_version"] == token and args["p_expected"] is None
                writes.append(args)
                mid = args["p_id"]
                dates[mid] = {"id":mid,"owner":"host","date":args["p_date"],"time":args["p_time"],
                              "agenda":args["p_agenda"],"cancelled":False,
                              "revision":"00000000-0000-0000-0000-000000000001"}
                if lose:
                    lose = False
                    return r.abort()
                body = mid
            elif name == "we_financial_date_note":
                assert args["p_pair_version"] == token and args["p_id"] in dates
                mid = args["p_id"]
                notes[(mid,actor)] = {"answer":args["p_answer"],"thanks":args["p_thanks"],
                                     "revision":"00000000-0000-0000-0000-000000000002"}
                body = mid
            elif name == "we_financial_date_cancel":
                assert actor == "host" and args["p_pair_version"] == token and args["p_id"] in dates
                dates[args["p_id"]]["cancelled"] = True
                body = args["p_id"]
            else:
                raise AssertionError(f"Unexpected RPC: {name}")
        else:
            return r.continue_()
        r.fulfill(status=status,content_type="application/json",body=json.dumps(body))

    def button(page,label):
        return page.get_by_role("button",name=label,exact=True)

    def visit(actor,width,theme):
        ctx = browser.new_context(viewport={"width":width,"height":800},color_scheme=theme,is_mobile=True,has_touch=True,
                                  service_workers="block")
        ctx.set_default_timeout(6000)
        ctx.route("**/*",route)
        page = ctx.new_page()
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.on("dialog",lambda dialog:dialog.accept())
        page.goto(base+"?go=secureAccounts")
        page.get_by_label("URL проекта").fill(base.rstrip("/"))
        page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
        button(page,"Сохранить настройки").click()
        page.get_by_label("Электронная почта").fill(actor+"@example.test")
        page.get_by_label("Пароль").fill("synthetic-secret")
        button(page,"Войти по почте").click()
        expect(page.get_by_role("heading",name="Мы",exact=True)).to_be_focused()
        button(page,"Планы").click()
        button(page,"Финансовое свидание").press("Enter")
        expect(page.get_by_role("heading",name="Финансовое свидание",exact=True)).to_be_focused()
        return ctx,page

    ca,host = visit("host",320,"dark")
    assert host.evaluate("document.documentElement.scrollWidth") == 320
    button(host,"Назначить встречу").press("Enter")
    expect(host.get_by_label("Дата встречи")).to_be_focused()
    host.get_by_label("Дата встречи").fill("2035-02-13")
    host.get_by_label("Время встречи").fill("19:30")
    host.get_by_label("Повестка").fill("Тестовая <общая> цель")
    button(host,"Сохранить встречу").press("Enter")
    expect(host.get_by_role("alert")).to_be_focused()
    expect(host.get_by_label("Повестка")).to_have_value("Тестовая <общая> цель")
    button(host,"Сохранить встречу").press("Enter")
    expect(host.get_by_role("status")).to_contain_text("Встреча сохранена.")
    assert len(dates) == 1 and len(writes) == 2 and writes[0] == writes[1]
    expect(host.get_by_text("Тестовая <общая> цель",exact=False)).to_be_visible()
    host.get_by_role("button",name="Добавить мои заметки",exact=False).click()
    expect(host.get_by_label("Что отвечаю я")).to_be_focused()
    host.get_by_label("Что отвечаю я").fill("Ответ автора")
    button(host,"Сохранить заметки").click()
    expect(host.get_by_role("status")).to_contain_text("Заметки сохранены.")

    cb,partner = visit("partner",390,"light")
    assert partner.evaluate("document.documentElement.scrollWidth") == 390
    expect(partner.get_by_text("Тестовая <общая> цель",exact=False)).to_be_visible()
    expect(partner.get_by_text("Партнёр уже ответил.",exact=False)).to_be_visible()
    expect(partner.get_by_text("Ответ автора",exact=False)).to_have_count(0)
    expect(partner.get_by_role("button",name="Изменить встречу",exact=False)).to_have_count(0)
    expect(partner.get_by_role("button",name="Отменить встречу",exact=False)).to_have_count(0)
    partner.get_by_role("button",name="Добавить мои заметки",exact=False).click()
    partner.get_by_label("Благодарность").fill("Записка партнёра")
    button(partner,"Сохранить заметки").click()
    expect(partner.get_by_text("Ответ автора",exact=False)).to_be_visible()
    button(host,"Обновить").click()
    expect(host.get_by_text("Записка партнёра",exact=False)).to_be_visible()
    host.get_by_role("button",name="Отменить встречу",exact=False).click()
    expect(host.get_by_role("status")).to_contain_text("Встреча отменена.")
    expect(host.get_by_text("Записка партнёра",exact=False)).to_be_visible()
    expect(host.get_by_role("button",name="Изменить мои заметки",exact=False)).to_have_count(0)
    button(host,"К планам").press("Enter")
    expect(button(host,"Финансовое свидание")).to_be_focused()

    cc,outside = visit("outside",390,"dark")
    expect(outside.get_by_text("Подключите второго участника",exact=False)).to_be_visible()
    expect(outside.get_by_role("button",name="Назначить встречу",exact=True)).to_have_count(0)
    expect(outside.get_by_text("Записка партнёра",exact=False)).to_have_count(0)
    moved = True
    button(partner,"Обновить").click()
    expect(partner.get_by_text("Подключите второго участника",exact=False)).to_be_visible()
    expect(partner.get_by_text("Ответ автора",exact=False)).to_have_count(0)

    assert not errors and not remote and set(name for _,name in calls) <= {
        "we_pair_state","we_entry_list","we_client_features","we_financial_date_list","we_financial_date_save",
        "we_financial_date_note","we_financial_date_cancel"}, (errors,remote,calls)
    for ctx in (ca,cb,cc):
        ctx.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=root)) as server,sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser = pw.chromium.launch(executable_path=None if os.environ.get("WE_USE_PLAYWRIGHT_CHROMIUM") else shutil.which("chromium"))
        try:
            check(browser,f"http://127.0.0.1:{server.server_port}/")
            print("PASS: finance date, owner/partner/outsider, mutual reveal and stale membership; 320 dark / 390 light")
        finally:
            browser.close()
            server.shutdown()
