"""Run at the secure web entry point with local synthetic data and fixed delay.

CHROMIUM_PATH=/path/to/chrome python3 test/secure-journal-performance-browser.py
Use --baseline [--root PATH] to measure an unpatched checkout without paging assertions.
"""
import argparse
from collections import Counter
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import statistics
import threading
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


class Fixture:
    def __init__(self, number):
        self.calls = Counter()
        self.rows = [{
            "id":f"{n:05}", "owner":"me", "scope":"personal", "date":"2026-03-01",
            "kind":"income", "amount":100, "title":f"Учебная операция {n:05}"
        } for n in range(number)]
        self.rows[-1].update(title="Последняя учебная операция", amount=170000)
        self.rows.extend([
            {"id":"shared","owner":"partner","scope":"shared","date":"2026-03-01",
             "kind":"expense","amount":2500,"title":"Учебная общая операция"},
        ])


class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,fixture,**kwargs):
        self.fixture = fixture
        super().__init__(*args,**kwargs)

    def log_message(self,*_):
        pass

    def do_POST(self):
        path = urlparse(self.path).path
        payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length",0))) or b"{}")
        if path == "/auth/v1/token":
            assert payload["email"] == "me@example.test"
            result = {"access_token":"synthetic","refresh_token":"synthetic","expires_in":3600,
                      "user":{"id":"me","email":"me@example.test","email_confirmed_at":"2026-01-01"}}
        elif path == "/auth/v1/logout":
            result = {}
        else:
            assert self.headers["Authorization"] == "Bearer synthetic"
            assert payload == {}, (path,payload)
            rpc = path.rsplit("/we_",1)[1]
            self.fixture.calls[rpc] += 1
            if rpc == "entry_list":
                time.sleep(.35)
                result = self.fixture.rows
            elif rpc == "pair_state":
                time.sleep(.18)
                result = {"id":"demo-pair","members":2}
            elif rpc == "client_features":
                result = {"wallets":True,"categories":True,"budgets":True}
            elif rpc in ("wallet_list","category_list"):
                result = []
            else:
                raise AssertionError((rpc,payload))
        raw = json.dumps(result,ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def check(browser, base, fixture, count, width, dark, baseline):
    context = browser.new_context(viewport={"width":width,"height":800},is_mobile=True,
                                  has_touch=True,color_scheme="dark" if dark else "light",
                                  service_workers="block",reduced_motion="reduce")
    bad, errors = [], []

    def intercept(route):
        if route.request.url.startswith(base):
            return route.continue_()
        bad.append(route.request.url)
        return route.abort()

    context.route("**/*",intercept)
    page = context.new_page()
    page.on("pageerror",lambda e: errors.append(str(e)))
    context.new_cdp_session(page).send("Emulation.setCPUThrottlingRate",{"rate":4})
    page.goto(base+"?go=secureAccounts")
    page.get_by_label("URL проекта").fill(base)
    page.get_by_label("Публичный ключ").fill("sb_publishable_fixture")
    page.get_by_role("button",name="Сохранить настройки",exact=True).click()
    page.get_by_label("Электронная почта").fill("me@example.test")
    page.get_by_label("Пароль").fill("synthetic-password")
    start = time.perf_counter()
    page.get_by_role("button",name="Войти по почте",exact=True).click()
    expect(page.get_by_text("Учебная операция 00000",exact=True)).to_be_visible(timeout=15000)
    login_ms = round((time.perf_counter()-start)*1000)
    samples = page.evaluate("""
      async () => {
        const samples = [];
        for (let i=0;i<3;i++) {
          document.querySelector('#tabs [data-act="home"]').click();
          await new Promise(requestAnimationFrame);
          const started = performance.now();
          document.querySelector('#tabs [data-act="operations"]').click();
          const feed = document.querySelector('.sa-feed');
          samples.push({height:feed.offsetHeight, rows:feed.querySelectorAll('article').length,
                        nodes:feed.querySelectorAll('*').length, ms:performance.now()-started});
          await new Promise(requestAnimationFrame);
        }
        return samples;
      }
    """)
    assert len({s["rows"] for s in samples}) == 1
    assert page.evaluate("document.documentElement.scrollWidth") == width
    expected = count + 1699
    net = page.locator(".sa-net strong").inner_text().replace("\u00a0"," ").replace("\u202f"," ")
    assert net == f"{expected:,}".replace(","," ")+" ₽", net
    phone = "dark" if dark else "light"
    print(f"{count:>5} rows {width}px {phone}: login {login_ms} ms including fixture; "
          f"Operations sync DOM/layout median {statistics.median(s['ms'] for s in samples):.1f} ms; "
          f"{samples[0]['rows']} articles / {samples[0]['nodes']} descendant elements",flush=True)
    if baseline:
        assert samples[0]["rows"] == count
        before = fixture.calls.copy()
        scope_start = time.perf_counter()
        page.get_by_role("button",name="Общие",exact=True).click()
        expect(page.get_by_text("Учебная общая операция",exact=True)).to_be_visible()
        print(f"      scope switch {round((time.perf_counter()-scope_start)*1000)} ms; "
              f"new RPCs {dict(fixture.calls-before)}",flush=True)
    else:
        feed = page.locator(".sa-feed")
        expect(feed.locator("article")).to_have_count(60)
        expect(feed.get_by_text("Записи 1–60 из "+str(count),exact=True)).to_be_visible()
        expect(feed.get_by_text("Последняя учебная операция",exact=True)).to_have_count(0)
        before = fixture.calls.copy()
        feed.get_by_role("button",name="Следующие операции",exact=True).press("Enter")
        expect(feed.get_by_text("Записи 61–120 из "+str(count),exact=True)).to_be_focused()
        expect(feed.locator("article")).to_have_count(60)
        expect(feed.get_by_text("Учебная операция 00060",exact=True)).to_be_visible()
        feed.get_by_role("button",name="Предыдущие операции",exact=True).press("Enter")
        expect(feed.get_by_text("Записи 1–60 из "+str(count),exact=True)).to_be_focused()
        assert fixture.calls == before, (fixture.calls,before)
        page.get_by_role("button",name="Поиск и фильтры",exact=True).click()
        page.get_by_label("Название операции").fill("Последняя учебная операция")
        page.get_by_role("button",name="Найти",exact=True).click()
        expect(page.get_by_text("Последняя учебная операция",exact=True)).to_be_visible()
        page.get_by_role("button",name="К списку операций",exact=True).click()
        expect(page.locator(".sa-net strong")).to_have_text(net)
        feed.get_by_role("button",name="Следующие операции",exact=True).press("Enter")
        expect(feed.get_by_text("Записи 61–120 из "+str(count),exact=True)).to_be_focused()
        page.get_by_role("button",name="Общие",exact=True).click()
        expect(feed.locator("article")).to_have_count(1)
        expect(feed.get_by_text("Учебная общая операция",exact=True)).to_be_visible()
        expect(feed.get_by_role("button",name="Следующие операции",exact=True)).to_have_count(0)
        expect(feed.get_by_text("Учебная операция 00000",exact=True)).to_have_count(0)
        page.get_by_role("button",name="Личные",exact=True).click()
        expect(feed.get_by_text("Записи 1–60 из "+str(count),exact=True)).to_be_visible()
    assert not bad and not errors,(bad,errors)
    context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root",default=Path(__file__).resolve().parents[1],type=Path)
    parser.add_argument("--baseline",action="store_true")
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or shutil.which("chromium"))
        try:
            for count,width,dark in ((1000,320,True),(10000,390,False)):
                fixture = Fixture(count)
                handler = functools.partial(Handler,directory=args.root,fixture=fixture)
                with ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
                    threading.Thread(target=server.serve_forever,daemon=True).start()
                    try:
                        check(browser,f"http://127.0.0.1:{server.server_port}",fixture,count,width,dark,args.baseline)
                    finally:
                        server.shutdown()
        finally:
            browser.close()
