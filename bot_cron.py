import json
import os
import urllib.request

TOKEN = os.environ["BOT_TOKEN"]
API = f"https://api.telegram.org/bot{TOKEN}"
OFFSET_FILE = "offset.txt"


def api_call(method: str, payload: dict | None = None) -> dict:
    url = f"{API}/{method}"
    if payload is None:
        with urllib.request.urlopen(url, timeout=20) as r:
            return json.loads(r.read().decode())
    data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode())


def load_offset() -> int:
    if os.path.exists(OFFSET_FILE):
        txt = open(OFFSET_FILE, encoding="utf-8").read().strip()
        if txt.isdigit():
            return int(txt)
    return 0


def save_offset(val: int) -> None:
    with open(OFFSET_FILE, "w", encoding="utf-8") as f:
        f.write(str(val))


def main() -> None:
    offset = load_offset()
    res = api_call("getUpdates", {"offset": offset, "timeout": 5})
    updates = res.get("result", [])

    max_update_id = None
    for upd in updates:
        uid = upd["update_id"]
        max_update_id = uid if max_update_id is None else max(max_update_id, uid)
        msg = upd.get("message") or upd.get("edited_message")
        if not msg:
            continue
        chat_id = msg["chat"]["id"]
        text = msg.get("text", "")
        if text == "/start":
            reply = "سلام پلاس! این ربات با GitHub Actions (حالت Cron) جواب داد."
        else:
            reply = f"رسید:\n{text}"
        api_call("sendMessage", {"chat_id": chat_id, "text": reply})

    if max_update_id is not None:
        save_offset(max_update_id + 1)


if __name__ == "__main__":
    main()
