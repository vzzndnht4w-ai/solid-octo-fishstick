"""Локальная HTTPS-проверка Android callback. Данных Auth и устройства не нужно."""
import base64
import functools
import hashlib
import http.server
import os
import shutil
import ssl
import subprocess
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

PREFIX = "/solid-octo-fishstick/"
PAGE = "pilot-auth-confirmed.html"
TEST_SOURCE = "pilot-worker-test.html"
SCHEME = "com.wemoney.preview.pilot.auth://auth/email-confirmed"
QUERY = "?error=access_denied&code=synthetic-code"
FRAGMENT = "#access_token=synthetic-access&refresh_token=synthetic-refresh"


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if not self.path.startswith(PREFIX):
            return self.send_error(404)
        self.server.paths.append(self.path)
        self.path = "/" + self.path.removeprefix(PREFIX)
        if self.path == "/" + TEST_SOURCE:
            self.send_response(200)
            self.send_header("Content-Type","text/html")
            self.end_headers()
            self.wfile.write(b'<!doctype html><link rel="icon" href="data:,"><title>Worker test</title>')
        else:
            super().do_GET()


def check(browser, base, paths, width, dark, worker=False):
    context = browser.new_context(viewport={"width":width,"height":700},
                                  color_scheme="dark" if dark else "light", is_mobile=True, has_touch=True,
                                  service_workers="allow" if worker else "block")
    attempted = []

    def external(route):
        attempted.append(route.request.url)
        route.abort()

    context.route(lambda url: not url.startswith(base),external)
    # Exercise the actual email registration and login UI on browser engines without the static timeout helper.
    context.add_init_script("Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true })")
    page = context.new_page()
    errors = []
    page.on("pageerror",lambda error: errors.append(str(error)))
    if worker:
        page.goto(base+TEST_SOURCE)
        page.evaluate("""async () => {
          await navigator.serviceWorker.register('./sw.js');
          await navigator.serviceWorker.ready;
          if (!navigator.serviceWorker.controller) {
            await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
          }
        }""")
    start = len(paths)
    clean = base+PAGE
    page.goto(clean+QUERY+FRAGMENT)
    expect(page).to_have_url(clean)
    expect(page.get_by_role("heading",name="Вернитесь в «Мы»")).to_be_visible()
    expect(page.get_by_text("Эта страница не проверяет",exact=False)).to_be_visible()
    expect(page.get_by_text("с домашнего экрана",exact=False)).to_be_visible()
    opening = page.get_by_role("link",name="Открыть приложение")
    expect(opening).to_have_attribute("href",SCHEME)
    assert opening.evaluate("el => el.getBoundingClientRect().height") >= 44
    assert page.evaluate("document.documentElement.scrollWidth") == width
    assert page.locator("body").evaluate("el => getComputedStyle(el).backgroundColor") == (
        "rgb(30, 24, 24)" if dark else "rgb(250, 245, 235)")
    assert "synthetic" not in page.locator("body").inner_text()
    assert paths[start:] == [PREFIX+PAGE+("" if worker else QUERY)]
    if worker:
        assert not page.evaluate("""async () => {
          const names = await caches.keys();
          for (const name of names) {
            if ((await (await caches.open(name)).keys()).some(r => r.url.includes('pilot-auth-confirmed.html')))
              return true;
          }
          return false;
        }""")
    # Не запускаем реальное приложение в тесте браузера; проверяем пользовательский Enter и точный href.
    opening.evaluate("""el => el.addEventListener('click', event => {
      event.preventDefault();
      window.checkedTarget = el.getAttribute('href');
    }, {once:true})""")
    assert page.evaluate("typeof window.checkedTarget") == "undefined"
    page.keyboard.press("Tab")
    expect(opening).to_be_focused()
    page.keyboard.press("Enter")
    assert page.evaluate("window.checkedTarget") == SCHEME
    expect(page).to_have_url(clean)
    assert not errors and not attempted, (errors,attempted)
    context.close()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    handler = functools.partial(Handler,directory=root)
    with tempfile.TemporaryDirectory() as tmp, http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
        cert, key = str(Path(tmp)/"local.pem"),str(Path(tmp)/"local.key")
        subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
                        "-addext","subjectAltName=IP:127.0.0.1","-keyout",key,"-out",cert],check=True,capture_output=True)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert,key)
        server.socket = tls.wrap_socket(server.socket,server_side=True)
        server.paths = []
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                executable = os.getenv("CHROMIUM_PATH")
                if not executable and not os.getenv("WE_USE_PLAYWRIGHT_CHROMIUM"):
                    executable = shutil.which("chromium")
                # Chromium validates worker fetches independently. Trust only this temporary local key.
                pub = subprocess.check_output(["openssl","x509","-in",cert,"-pubkey","-noout"])
                der = subprocess.run(["openssl","pkey","-pubin","-outform","DER"],input=pub,check=True,capture_output=True).stdout
                pin = base64.b64encode(hashlib.sha256(der).digest()).decode()
                browser = pw.chromium.launch(executable_path=executable,args=["--ignore-certificate-errors-spki-list="+pin])
                base = f"https://127.0.0.1:{server.server_port}{PREFIX}"
                check(browser,base,server.paths,320,dark=True)
                check(browser,base,server.paths,390,dark=False,worker=True)
                browser.close()
        finally:
            server.shutdown()
    print("PASS: clean HTTPS callback, manual-only exact URI, active PWA strips query and never caches; 320 dark / 390 light")
