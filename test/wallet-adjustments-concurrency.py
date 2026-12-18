"""Optional regression: python test/wallet-adjustments-concurrency.py (PostgreSQL 15+ binaries on PATH).
Always creates a temporary cluster on loopback with random credentials and only synthetic data.
"""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess as sp
import tempfile
import time
from uuid import uuid4

DOCS = Path(__file__).resolve().parents[1] / "docs"
UID = "00000000-0000-0000-0000-000000000001"
P = "00000000-0000-0000-0000-000000000011"
Q = "00000000-0000-0000-0000-000000000012"
ROLE = f"set role authenticated; set request.jwt.claim.sub='{UID}';"
BOOTSTRAP = f"""
create role authenticated; create role anon; create schema auth;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,
  phone text,phone_confirmed_at timestamptz,is_anonymous boolean not null default false);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
insert into auth.users(id,email,email_confirmed_at) values ('{UID}','example@example.test',now());
"""


def reconcile(expected, target, request_id=None):
    return f"select public.we_wallet_adjust('{request_id or uuid4()}','{P}','reconcile','{expected}','{target}',null);"


def transfer(amount):
    return f"select public.we_transfer_create('{uuid4()}','2026-01-02',{amount},null,'{P}','{Q}');"


class Cluster:
    def __init__(self, path):
        self.path = Path(path)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = str(probe.getsockname()[1])
        self.data = str(Path(path) / "data")
        self.log = str(Path(path) / "postgres.log")
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        self.env["PGPASSWORD"] = uuid4().hex + uuid4().hex
        self.env["PGOPTIONS"] = "-c statement_timeout=10000 -c client_min_messages=error"
        self.children = []

    def make(self):
        for cmd in ("initdb", "pg_ctl", "postgres", "psql"):
            assert shutil.which(cmd), f"Required PostgreSQL binary not on PATH: {cmd}"
        pwfile = self.path / "password"
        pwfile.write_text(self.env["PGPASSWORD"]+"\n")
        sp.run(["initdb", "-D", self.data, "-U", "wm_test", "--locale=C", "--encoding=UTF8",
                "--auth-local=reject", "--auth-host=scram-sha-256", f"--pwfile={pwfile}", "--no-sync"],
               env=self.env, stdout=sp.DEVNULL, check=True, timeout=30)
        pwfile.unlink()
        try:
            sp.run(["pg_ctl", "-D", self.data, "-l", self.log,
                    "-o", f"-k '' -c listen_addresses=127.0.0.1 -p {self.port}", "-w", "start"],
                   env=self.env, stdout=sp.DEVNULL, check=True, timeout=20)
        except sp.CalledProcessError:
            print(Path(self.log).read_text())
            raise

    def close(self):
        for child in self.children:
            if child.poll() is None:
                child.kill()
                child.communicate()
        if Path(self.data, "postmaster.pid").exists():
            sp.run(["pg_ctl", "-D", self.data, "-m", "immediate", "-w", "stop"],
                   env=self.env, stdout=sp.DEVNULL, check=True, timeout=15)

    def start_psql(self, name):
        child = sp.Popen(["psql", "-XqAt", "-h", "127.0.0.1", "-p", self.port, "-U", "wm_test",
                          "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"],
                         stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.PIPE, text=True,
                         env={**self.env, "PGAPPNAME": name})
        self.children.append(child)
        return child

    def once(self, sql, role=True):
        child = self.start_psql("wm-test")
        out, err = child.communicate((ROLE if role else "") + sql, timeout=12)
        assert not child.returncode, err
        return out.strip()

    def hold(self, sql, role=True, level=""):
        child = self.start_psql("wm-holder")
        child.stdin.write((ROLE if role else "") + "begin " + level + ";\n" + sql + "\n\\echo READY\n")
        child.stdin.flush()
        lines = []
        while True:
            line = child.stdout.readline()
            assert line, child.stderr.read()
            if line.strip() == "READY":
                return child, "\n".join(lines)
            lines.append(line.strip())

    def start_waiter(self, sql):
        child = self.start_psql("wm-waiter")
        child.stdin.write(ROLE + sql + "\n")
        child.stdin.flush()
        until = time.monotonic() + 6
        while time.monotonic() < until:
            locked = self.once("""select exists (select 1 from pg_stat_activity
              where application_name='wm-waiter' and wait_event_type='Lock');""", role=False)
            if locked == "t":
                return child
            assert child.poll() is None, child.stderr.read()
            time.sleep(0.03)
        raise AssertionError("Second PostgreSQL session never blocked on the first")

    def finish(self, child, sql="", error=None):
        out, err = child.communicate(sql, timeout=12)
        if error is None:
            assert not child.returncode, err
        else:
            assert child.returncode and error in err, (out, err)
        return out.strip()

    def balance(self, wid):
        out = self.once("select w->>'balance' from jsonb_array_elements(public.we_wallet_list()) w "
                        f"where w->>'id'='{wid}';")
        return int(out)


def check(cluster):
    cluster.once(BOOTSTRAP, role=False)
    for name in ("accounts-auth", "accounts-auth-phone", "accounts-auth-trash",
                 "accounts-auth-wallets", "accounts-auth-transfers", "accounts-auth-adjustments",
                 "accounts-auth-categories"):
        cluster.once((DOCS / f"{name}.sql").read_text(), role=False)
    cluster.once(f"""
      select public.we_wallet_save('{P}','personal','A','cash');
      select public.we_wallet_save('{Q}','personal','B','card');
      select public.we_wallet_adjust('{uuid4()}','{P}','opening','0','100',null);
    """)

    # Move wins before reconciliation's balance read, which must now reject the old expectation.
    holder, _ = cluster.hold(transfer(25))
    waiter = cluster.start_waiter(reconcile(100, 200))
    cluster.finish(holder, "commit;")
    cluster.finish(waiter, error="PT409")
    assert (cluster.balance(P), cluster.balance(Q)) == (75, 25)

    holder, _ = cluster.hold(reconcile(75, 60))
    waiter = cluster.start_waiter(reconcile(75, 40))
    cluster.finish(holder, "commit;")
    cluster.finish(waiter, error="PT409")
    assert cluster.balance(P) == 60

    repeated = reconcile(60, 61)
    holder, first = cluster.hold(repeated)
    waiter = cluster.start_waiter(repeated)
    cluster.finish(holder, "commit;")
    assert json.loads(cluster.finish(waiter)) == json.loads(first)
    assert cluster.balance(P) == 61

    # Postgres must abort a stale repeatable-read snapshot after the same guard version changes.
    holder, _ = cluster.hold("select public.we_wallet_list();", level="isolation level repeatable read")
    cluster.once(transfer(11))
    cluster.finish(holder, reconcile(61, 100) + "commit;", error="40001")
    assert (cluster.balance(P), cluster.balance(Q)) == (50, 36)

    holder, _ = cluster.hold(transfer(10))
    waiter = cluster.start_waiter(reconcile(50, 45))
    cluster.finish(holder, "rollback;")
    cluster.finish(waiter)
    assert (cluster.balance(P), cluster.balance(Q)) == (45, 36)

    # The adjustment owns the guard; archive owns the wallet row and waits.
    # Adjustment's fresh read plus compatible FK key-share can finish before archive.
    holder, _ = cluster.hold(f"select we_private.wallet_touch(array['{P}']::uuid[],false);", role=False)
    waiter = cluster.start_waiter(f"select public.we_wallet_set_archived('{P}',true);")
    data = cluster.finish(holder, ROLE + reconcile(45, 44) + "commit;")
    assert json.loads(data)["target"] == "44"
    cluster.finish(waiter)
    assert cluster.balance(P) == 44

    cluster.once(f"select public.we_wallet_set_archived('{P}',false);")
    holder, _ = cluster.hold(f"select public.we_wallet_set_archived('{P}',true);")
    waiter = cluster.start_waiter(reconcile(44, 43))
    cluster.finish(holder, "commit;")
    cluster.finish(waiter, error="42501")
    assert cluster.balance(P) == 44

    cluster.once(f"select public.we_wallet_set_archived('{P}',false);")
    entry_id = uuid4()
    cluster.once(f"select public.we_entry_save_with_wallet('{entry_id}','2026-01-02',15,'income','Тест','personal','{P}');")
    assert cluster.balance(P) == 59
    holder, _ = cluster.hold(f"select public.we_entry_to_trash('{entry_id}');")
    waiter = cluster.start_waiter(reconcile(59, 70))
    cluster.finish(holder, "commit;")
    cluster.finish(waiter, error="PT409")
    assert cluster.balance(P) == 44
    # The category link and expense commit together; archiving cannot sneak past
    # validation in a concurrent session in either order.
    category_id, expense_id = uuid4(), uuid4()
    cluster.once(f"select public.we_category_save('{category_id}','personal','expense','Еда');")
    rearchive = f"select public.we_category_set_archived('{category_id}',true);"
    def select_expense(eid):
        return (
            f"select public.we_entry_save_with_category('{eid}','2026-01-02',7,"
            f"'expense','Тест','personal','{P}','{category_id}');"
        )
    holder, row = cluster.hold(select_expense(expense_id))
    assert json.loads(row)["category_id"] == str(category_id)
    waiter = cluster.start_waiter(rearchive)
    cluster.finish(holder, "commit;")
    cluster.finish(waiter)
    assert cluster.balance(P) == 37
    cluster.once(f"select public.we_category_set_archived('{category_id}',false);")
    holder, _ = cluster.hold(rearchive)
    waiter = cluster.start_waiter(select_expense(uuid4()))
    cluster.finish(holder, "commit;")
    cluster.finish(waiter, error="42501")
    assert cluster.balance(P) == 37

    print("PASS: real PostgreSQL locks, retry, stale checks, rollback, trash, category and wallet archive")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="we-pg-test-") as work:
        cluster = Cluster(work)
        try:
            cluster.make()
            check(cluster)
        finally:
            cluster.close()
