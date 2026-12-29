import json
import os
import urllib.error
import urllib.request

TOKEN = os.environ["BOT_TOKEN"]
DEFAULT_ADMIN_ID = "5962418714"
ADMIN_ID = (os.environ.get("ADMIN_ID") or DEFAULT_ADMIN_ID).strip()
API = f"https://api.telegram.org/bot{TOKEN}"
OFFSET_FILE = "offset.txt"


def api_call(method: str, payload: dict | None = None) -> dict:
    url = f"{API}/{method}"
    try:
        if payload is None:
            with urllib.request.urlopen(url, timeout=20) as r:
                return json.loads(r.read().decode())
        data = json.dumps(payload).encode()
        req = urllib.request.Request(
            url, data=data, headers={"Content-Type": "application/json"}
        )
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        raise RuntimeError(f"Telegram HTTP {e.code} on {method}: {body}") from e


def load_offset() -> int:
    if os.path.exists(OFFSET_FILE):
        with open(OFFSET_FILE, encoding="utf-8") as f:
            txt = f.read().strip()
        if txt.isdigit():
            return int(txt)
    return 0


def save_offset(val: int) -> None:
    with open(OFFSET_FILE, "w", encoding="utf-8") as f:
        f.write(str(val))


def notify_admin(msg: dict) -> None:
    if not ADMIN_ID.isdigit():
        return
    admin_chat_id = int(ADMIN_ID)
    from_user = msg.get("from", {})
    sender_id = msg["chat"]["id"]
    if sender_id == admin_chat_id:
        return

    name = from_user.get("first_name", "کاربر")
    username = from_user.get("username")
    tag = f"@{username}" if username else "بدون یوزرنیم"

    try:
        api_call(
            "sendMessage",
            {
                "chat_id": admin_chat_id,
                "text": f"📩 پیام جدید از {name} ({tag}) | id: {sender_id}",
            },
        )
        api_call(
            "copyMessage",
            {
                "chat_id": admin_chat_id,
                "from_chat_id": sender_id,
                "message_id": msg["message_id"],
            },
        )
    except Exception as exc:
        print(f"notify_admin failed for {sender_id}: {exc}")


def main() -> None:
    offset = load_offset()
    res = api_call("getUpdates", {"offset": offset, "timeout": 5})
    updates = res.get("result", [])
    print(f"offset={offset}, updates={len(updates)}")

    max_update_id = None
    for upd in updates:
        uid = upd["update_id"]
        max_update_id = uid if max_update_id is None else max(max_update_id, uid)

        msg = upd.get("message") or upd.get("edited_message")
        if not msg:
            continue

        chat_id = msg["chat"]["id"]
        notify_admin(msg)

        text = (msg.get("text") or "").strip()
        if text == "/start":
            reply = "سلام! خوش اومدی. پیام خودت رو بفرست تا بررسی بشه."
        elif text.lower() in ("سلام", "salam"):
            reply = "سلام! در خدمتم."
        elif text:
            reply = "پیامت رسید و برای ادمین فرستاده شد."
        else:
            reply = "فایلت رسید و برای ادمین فرستاده شد."

        if str(chat_id) != ADMIN_ID:
            try:
                api_call("sendMessage", {"chat_id": chat_id, "text": reply})
            except Exception as exc:
                print(f"reply failed for {chat_id}: {exc}")

    if max_update_id is not None:
        save_offset(max_update_id + 1)


if __name__ == "__main__":
    main()
