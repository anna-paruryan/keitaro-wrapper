"""Демо без доступа к Keitaro: фейковый Keitaro + приложение, подключённое к нему.

Запуск из папки backend (обычный `uvicorn` перед этим остановите: Ctrl+C):

    python scripts/demo.py

* http://127.0.0.1:8000 - приложение (фронтенд из `npm run dev` работает с ним как обычно);
* http://127.0.0.1:8001 - фейковый Keitaro: страница, где можно менять потоки «прямо в Keitaro»
  (доли, добавить или убрать оффер). Нужна, чтобы проверить Fetch при несохранённом черновике.

Настоящий .env для Keitaro не используется и не меняется. База отдельная (data/demo.db) и очищается
при каждом запуске, данные фейкового Keitaro тоже начинаются заново. Остановить: Ctrl+C.
"""

import html
import os
import socket
import sys
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)  # .env и data/ ищутся относительно папки backend

FAKE_PORT = 8001
APP_PORT = 8000
API_KEY = "demo-key"
DB_FILE = ROOT / "data" / "demo.db"

# Переменные окружения сильнее .env: приложение пойдёт в фейковый Keitaro и в отдельную базу
os.environ["KEITARO_URL"] = f"http://127.0.0.1:{FAKE_PORT}"
os.environ["KEITARO_API_KEY"] = API_KEY
os.environ["DATABASE_URL"] = "sqlite:///./data/demo.db"
# Запросы к 127.0.0.1 не должны уходить в системный прокси/VPN Windows (иначе приложение получит 502)
os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"

import uvicorn  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse  # noqa: E402

from app import models  # noqa: E402,F401  (регистрирует таблицы)
from app.config import get_settings  # noqa: E402
from app.db import Base, make_engine  # noqa: E402
from app.keitaro import KeitaroClient, KeitaroError  # noqa: E402

OFFER_NAMES = {
    101: "Mixfuw BEAUTY-RO",
    102: "Pilulka SLIM-PL",
    103: "Zenith CARE-BG",
    104: "Vitalix JOINT-MX",
    105: "Glowra SKIN-AU",
    106: "Cardiox PRESSURE-RO",
    107: "Slimora DIET-PL",
    108: "Hairex GROW-BG",
    109: "Prostix MEN-MX",
    110: "Visiox EYES-AU",
}


# --------------------------------------------------------------------------- данные фейкового Keitaro
class FakeKeitaro:
    def __init__(self, prefix: str, domain: str, group: str, source: str):
        self.lock = threading.Lock()
        self.offers = [{"id": i, "name": n, "state": "active"} for i, n in OFFER_NAMES.items()]
        self.offers.append({"id": 111, "name": "Old offer (deleted)", "state": "deleted"})
        self.domains = [{"id": 1, "name": domain}]
        self.groups = [{"id": 1, "name": group, "type": "campaigns"}, {"id": 2, "name": group, "type": "offers"}]
        self.sources = [{"id": 1, "name": source}]
        self.filters = [{"name": "country"}, {"name": "ip"}]
        self.campaigns: dict[int, dict] = {}
        self.streams: dict[int, dict] = {}
        self.used_names: set[str] = set()
        self._cid = 0
        self._sid = 0
        # Готовые кампании для проверки редактора
        self.seed(f"{prefix}demo_three_offers", [(101, 34), (102, 33), (103, 33)])
        self.seed(f"{prefix}demo_30_70", [(101, 30), (102, 70)])

    def new_campaign(self, body: dict) -> dict:
        self._cid += 1
        campaign = {"type": "position", "state": "active", **body, "id": self._cid}
        campaign.setdefault("alias", f"demo{self._cid}")
        self.campaigns[self._cid] = campaign
        self.used_names.add(campaign["name"])
        return campaign

    def new_stream(self, body: dict) -> dict:
        self._sid += 1
        stream = {"state": "active", "filters": [], "offers": [], **body, "id": self._sid}
        self.streams[self._sid] = stream
        return stream

    def seed(self, name: str, offers: list[tuple[int, int]]) -> None:
        c = self.new_campaign({"name": name})
        self.new_stream({
            "campaign_id": c["id"], "position": 1, "name": "AU → Google", "schema": "redirect", "type": "regular",
            "action_type": "http", "action_payload": "https://www.google.com",
            "filters": [{"name": "country", "mode": "accept", "payload": ["AU"]}],
        })
        self.new_stream({
            "campaign_id": c["id"], "position": 2, "name": "Offers", "schema": "landings", "type": "regular",
            "action_type": "http", "offers": [{"offer_id": o, "share": s, "state": "active"} for o, s in offers],
        })

    def offer_name(self, offer_id: int) -> str:
        return next((o["name"] for o in self.offers if o["id"] == offer_id), f"Offer #{offer_id}")


settings = get_settings()
fake = FakeKeitaro(
    prefix=settings.campaign_prefix,
    domain=settings.keitaro_domain or "demo.local",
    group=settings.keitaro_group_name or "FORTESTS",
    source=settings.keitaro_source_name or "FORTESTS",
)


# --------------------------------------------------------------------------- Admin API (то, что зовёт app/keitaro.py)
fake_app = FastAPI(title="Fake Keitaro")
V1 = "/admin_api/v1"


@fake_app.middleware("http")
async def check_api_key(request: Request, call_next):
    if request.url.path.startswith(V1) and request.headers.get("Api-Key") != API_KEY:
        return JSONResponse({"error": "Unauthorized"}, status_code=401)
    return await call_next(request)


def not_found(what: str) -> JSONResponse:
    return JSONResponse({"error": f"{what} not found"}, status_code=404)


@fake_app.get(f"{V1}/offers")
def api_offers():
    return fake.offers


@fake_app.get(f"{V1}/offers/{{offer_id}}")
def api_offer(offer_id: int):
    found = next((o for o in fake.offers if o["id"] == offer_id), None)
    return found or not_found("Offer")


@fake_app.get(f"{V1}/domains")
def api_domains():
    return fake.domains


@fake_app.get(f"{V1}/groups")
def api_groups(type: str = ""):  # noqa: A002 - так называется параметр в Keitaro
    if not type:
        return JSONResponse({"error": "Param 'type' is required."}, status_code=400)
    return [g for g in fake.groups if g["type"] == type]


@fake_app.get(f"{V1}/traffic_sources")
def api_sources():
    return fake.sources


@fake_app.get(f"{V1}/stream_filters")
def api_filters():
    return fake.filters


@fake_app.get(f"{V1}/campaigns")
def api_campaigns():
    return list(fake.campaigns.values())


@fake_app.post(f"{V1}/campaigns")
async def api_create_campaign(request: Request):
    body = await request.json()
    with fake.lock:
        if body.get("name") in fake.used_names:
            return JSONResponse({"name": ["Name has already been used"]}, status_code=422)
        return fake.new_campaign(body)


@fake_app.get(f"{V1}/campaigns/{{cid}}")
def api_campaign(cid: int):
    return fake.campaigns.get(cid) or not_found("Campaign")


@fake_app.delete(f"{V1}/campaigns/{{cid}}")
def api_delete_campaign(cid: int):
    with fake.lock:
        if fake.campaigns.pop(cid, None) is None:
            return not_found("Campaign")
        fake.streams = {k: v for k, v in fake.streams.items() if v["campaign_id"] != cid}
    return JSONResponse(None, status_code=204)


@fake_app.get(f"{V1}/campaigns/{{cid}}/streams")
def api_campaign_streams(cid: int):
    if cid not in fake.campaigns:
        return not_found("Campaign")
    return [s for s in fake.streams.values() if s["campaign_id"] == cid]


@fake_app.post(f"{V1}/streams")
async def api_create_stream(request: Request):
    body = await request.json()
    if not body.get("action_type"):  # как настоящий Keitaro
        return JSONResponse({"action_type": ["Action Type is required"]}, status_code=422)
    with fake.lock:
        return fake.new_stream(body)


@fake_app.put(f"{V1}/streams/{{sid}}")
async def api_update_stream(sid: int, request: Request):
    body = await request.json()
    with fake.lock:
        if sid not in fake.streams:
            return not_found("Stream")
        fake.streams[sid].update({k: v for k, v in body.items() if k != "id"})
        return fake.streams[sid]


@fake_app.post(f"{V1}/report/build")
def api_report():
    return {"rows": [], "total": 0}


# --------------------------------------------------------------------------- страница «админки» Keitaro
PAGE_STYLE = """
body{font-family:system-ui,sans-serif;max-width:860px;margin:24px auto;padding:0 16px;color:#222}
h1{font-size:22px} h2{font-size:17px;margin:24px 0 8px} .muted{color:#777;font-size:13px}
.stream{border:1px solid #ddd;border-radius:8px;padding:12px 14px;margin:10px 0}
table{border-collapse:collapse;width:100%} td{padding:4px 6px;border-bottom:1px solid #eee}
input[type=number]{width:70px} button{padding:6px 14px;cursor:pointer}
.sum{font-weight:600} .bad{color:#c0392b}
"""


def render_page() -> str:
    parts = [
        f"<!doctype html><meta charset='utf-8'><title>Fake Keitaro</title><style>{PAGE_STYLE}</style>",
        "<h1>Fake Keitaro</h1>",
        "<p class='muted'>Это «трекер» для проверки без доступа к настоящему Keitaro. Правки здесь - это правки "
        "«прямо в Keitaro»: потом нажмите Fetch Streams в приложении.</p>",
    ]
    for c in fake.campaigns.values():
        parts.append(f"<h2>#{c['id']} {html.escape(str(c['name']))}</h2>")
        for s in [s for s in fake.streams.values() if s["campaign_id"] == c["id"]]:
            title = f"Stream #{s['id']} · {html.escape(str(s.get('name', '')))} · position {s.get('position')}"
            if not s.get("offers") and s.get("schema") != "landings":
                parts.append(f"<div class='stream'>{title} <span class='muted'>(redirect, без офферов)</span></div>")
                continue
            rows, total = [], 0
            in_stream = set()
            for o in s.get("offers", []):
                oid, share = int(o["offer_id"]), int(o.get("share") or 0)
                in_stream.add(oid)
                active = o.get("state", "active") == "active"
                total += share if active else 0
                rows.append(
                    f"<tr><td>{oid} {html.escape(fake.offer_name(oid))}{'' if active else ' <span class=muted>(disabled)</span>'}</td>"
                    f"<td><input type='number' name='share_{oid}' value='{share}' min='0' max='100'> %</td>"
                    f"<td><label><input type='checkbox' name='remove_{oid}'> убрать</label></td></tr>"
                )
            options = "".join(
                f"<option value='{o['id']}'>{o['id']} {html.escape(o['name'])}</option>"
                for o in fake.offers if o["state"] != "deleted" and o["id"] not in in_stream
            )
            cls = "sum" if total == 100 else "sum bad"
            parts.append(
                f"<form class='stream' method='post' action='/ui/streams/{s['id']}'><div>{title}</div>"
                f"<table>{''.join(rows)}</table>"
                f"<p>Добавить оффер: <select name='add_offer'><option value=''>—</option>{options}</select> "
                f"доля <input type='number' name='add_share' value='0' min='0' max='100'> %</p>"
                f"<p><span class='{cls}'>Сумма: {total}%</span> &nbsp; <button>Сохранить в «Keitaro»</button></p></form>"
            )
    return "".join(parts)


@fake_app.get("/", response_class=HTMLResponse)
def ui_index():
    return render_page()


@fake_app.post("/ui/streams/{sid}")
async def ui_update_stream(sid: int, request: Request):
    form = {k: v[-1] for k, v in parse_qs((await request.body()).decode()).items()}  # без python-multipart
    with fake.lock:
        stream = fake.streams.get(sid)
        if stream is not None:
            offers = []
            for o in stream.get("offers", []):
                oid = int(o["offer_id"])
                if f"remove_{oid}" in form:
                    continue
                share = form.get(f"share_{oid}", o.get("share", 0))
                offers.append({**o, "share": int(share or 0)})
            if form.get("add_offer"):
                offers.append({"offer_id": int(form["add_offer"]), "share": int(form.get("add_share") or 0), "state": "active"})
            stream["offers"] = offers
    return RedirectResponse("/", status_code=303)


# --------------------------------------------------------------------------- запуск
def reset_demo_db() -> None:
    DB_FILE.unlink(missing_ok=True)
    engine = make_engine(os.environ["DATABASE_URL"])
    Base.metadata.create_all(engine)
    engine.dispose()


def run_fake() -> None:
    uvicorn.Server(uvicorn.Config(fake_app, host="127.0.0.1", port=FAKE_PORT, log_level="warning")).run()


def port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def check_fake() -> str:
    """Тем же клиентом, что и приложение, спрашиваем фейковый Keitaro: если он не отвечает, сразу видно почему."""
    client = KeitaroClient(os.environ["KEITARO_URL"], API_KEY, timeout=3)
    error = ""
    for _ in range(50):
        try:
            return f"OK, фейковый Keitaro отвечает ({len(client.list_offers())} офферов)"
        except KeitaroError as exc:
            error = exc.message
            time.sleep(0.1)
    return f"ОШИБКА: фейковый Keitaro не отвечает: {error}"


def main() -> None:
    busy = [p for p in (APP_PORT, FAKE_PORT) if not port_is_free(p)]
    if busy:
        print(
            f"\n  {'Порты' if len(busy) > 1 else 'Порт'} {', '.join(map(str, busy))} {'заняты' if len(busy) > 1 else 'занят'}: "
            "скорее всего, ещё работает обычный uvicorn или прошлый demo.\n"
            "  Остановите его (Ctrl+C в том терминале, где он запущен, или закройте тот терминал) и запустите demo снова.\n"
        )
        sys.exit(1)
    reset_demo_db()
    threading.Thread(target=run_fake, daemon=True).start()
    print("\n  Проверка: " + check_fake())
    print(
        "\n"
        "  DEMO: приложение работает с фейковым Keitaro, а не с настоящим\n"
        f"  Фейковый Keitaro (менять потоки «в Keitaro»): http://127.0.0.1:{FAKE_PORT}\n"
        f"  Приложение (API):                           http://127.0.0.1:{APP_PORT}\n"
        "  Фронтенд: во втором терминале  cd client  ->  npm run dev\n"
        f"  Кампании: {', '.join(c['name'] for c in fake.campaigns.values())}\n"
        "  Остановить: Ctrl+C\n"
    )
    uvicorn.run("app.main:app", host="127.0.0.1", port=APP_PORT)


if __name__ == "__main__":
    main()