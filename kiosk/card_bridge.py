#!/usr/bin/env python3
"""ตัวกลางอ่านบัตรประชาชนไทยสำหรับเว็บลงทะเบียน (รับเฉพาะ localhost).

  python card_bridge.py                       พอร์ต 8787, อนุญาตเว็บที่ http://127.0.0.1:5500 / http://localhost:5500
  python card_bridge.py --origin http://127.0.0.1:8080
                                              เพิ่มที่มาของเว็บที่อนุญาต (ใส่ซ้ำได้หลายครั้ง)

Endpoint:  /health (เปิดดูได้) · /status · /read  (สองตัวหลังต้องมี Origin ที่อนุญาตเท่านั้น)
ไม่บันทึกข้อมูลบัตรลงไฟล์หรือ log
"""
import argparse
import base64
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from smartcard.Exceptions import CardConnectionException, ListReadersException, NoCardException
from smartcard.System import readers

SELECT = [0x00, 0xA4, 0x04, 0x00, 0x08, 0xA0, 0x00, 0x00, 0x00, 0x54, 0x48, 0x00, 0x01]
FIELDS = {"cid": (0x0004, 0x0D), "th_name": (0x0011, 0x64), "address": (0x1579, 0x64)}
PHOTO_PARTS = 20
PHOTO_PART_BYTES = 0xFF
MAX_PHOTO_BYTES = PHOTO_PARTS * PHOTO_PART_BYTES
ALLOWED_ORIGINS = {"http://127.0.0.1:5500", "http://localhost:5500"}

# PC/SC ใช้ได้ทีละงาน: กัน /status กับ /read ชนกันเมื่อมีหลายแท็บ/หลายคำขอ
PCSC_LOCK = threading.Lock()


def decode_thai(data):
    return bytes(data).decode("tis-620", errors="replace").replace("\x00", "").strip()


def valid_cid(cid):
    if len(cid) != 13 or not cid.isdigit():
        return False
    total = sum(int(cid[i]) * (13 - i) for i in range(12))
    return (11 - total % 11) % 10 == int(cid[12])


def parse_name(raw):
    parts = [p.strip() for p in raw.split("#")] + [""] * 4
    return {"prefix": parts[0], "first": parts[1], "middle": parts[2], "last": parts[3]}


_PLACE_PREFIXES = {
    "tambon": ("ตำบล", "ต.", "แขวง"),
    "amphoe": ("อำเภอ", "อ.", "เขต"),
    "province": ("จังหวัด", "จ."),
}
_MOO_RE = re.compile(r"^(?:หมู่ที่|หมู่\s*ที่|ม\.)\s*\d")   # "หมู่ที่ 4" = เลขหมู่ (ไม่ใช่ "หมู่บ้าน...")


def parse_address(raw):
    """ที่อยู่บนบัตรคั่นด้วย #  เช่น 12/3#หมู่ที่ 4#หมู่บ้านสุขใจ#ตำบลบ้านกอก#อำเภอจัตุรัส#จังหวัดชัยภูมิ
    คืน house / moo (หมู่ที่) / village (หมู่บ้าน) / other (ซอย ถนน ฯลฯ) / tambon / amphoe / province / raw"""
    parts = [p.strip() for p in raw.split("#") if p.strip()]
    result = {"house": "", "moo": "", "village": "", "other": "",
              "tambon": "", "amphoe": "", "province": "", "raw": raw}
    other = []
    for index, part in enumerate(parts):
        matched = False
        for key, names in _PLACE_PREFIXES.items():
            for prefix in names:
                if part.startswith(prefix) and not result[key]:
                    result[key] = part[len(prefix):].strip()
                    matched = True
                    break
            if matched:
                break
        if matched:
            continue
        if _MOO_RE.match(part) and not result["moo"]:
            result["moo"] = part
        elif part.startswith("หมู่บ้าน") and not result["village"]:
            result["village"] = part
        elif index == 0 and not result["house"]:
            result["house"] = part
        else:
            other.append(part)
    if not result["province"] and other and "กรุงเทพ" in other[-1]:
        result["province"] = other.pop()
    result["other"] = " ".join(other)
    return result


def reader_list():
    try:
        return list(readers())
    except ListReadersException:
        return []


def _status_via_pcsc(reader):
    """ถามสถานะจาก PC/SC โดยตรง (SCardGetStatusChange) ไม่ต้องเชื่อมต่อ/จ่ายไฟบัตร
    จึงไม่รีเซ็ตชิปทุกครั้งที่โพล. คืน None ถ้าใช้ไม่ได้ให้ไปใช้วิธีสำรอง"""
    try:
        from smartcard import scard
        flags_map = (("present", scard.SCARD_STATE_PRESENT), ("mute", scard.SCARD_STATE_MUTE),
                     ("unpowered", scard.SCARD_STATE_UNPOWERED), ("exclusive", scard.SCARD_STATE_EXCLUSIVE))
        hresult, hcontext = scard.SCardEstablishContext(scard.SCARD_SCOPE_USER)
        if hresult != scard.SCARD_S_SUCCESS:
            return None
        try:
            hresult, states = scard.SCardGetStatusChange(hcontext, 0, [(str(reader), scard.SCARD_STATE_UNAWARE)])
            if hresult != scard.SCARD_S_SUCCESS or not states:
                return None
            event = states[0][1]
            flags = [name for name, bit in flags_map if event & bit]
            # Windows บางรุ่นรายงาน PRESENT + UNPOWERED ก่อนการ connect ครั้งแรก
            # ไม่ใช่ความผิดพลาด เพราะการอ่านจริงจะจ่ายไฟให้ชิปเอง
            if "present" in flags and "unpowered" in flags:
                flags.remove("unpowered")
            return flags
        finally:
            scard.SCardReleaseContext(hcontext)
    except Exception:
        return None


def _status_via_connect(reader):
    """วิธีสำรอง: ลองเชื่อมต่อบัตรจริง (จะจ่ายไฟบัตรชั่วคราว)"""
    conn = reader.createConnection()
    try:
        conn.connect()
        return ["present"]
    except NoCardException:
        return []
    except CardConnectionException as exc:
        text = str(exc).lower()
        if "sharing violation" in text or "0x8010000b" in text:
            return ["present", "exclusive"]
        if "unresponsive" in text or "0x80100066" in text:
            return ["present", "mute"]
        return ["present"]
    finally:
        try:
            conn.disconnect()
        except Exception:
            pass


def reader_status(reader):
    flags = _status_via_pcsc(reader)
    return flags if flags is not None else _status_via_connect(reader)


def read_cla(atr):
    """บัตรรุ่น ATR ขึ้นต้น 3B 67 ใช้ CLA 00 ส่วนรุ่นอื่น (เช่น 3B 79 ของบัตรปัจจุบัน) ใช้ CLA 80"""
    return 0x00 if list(atr[:2]) == [0x3B, 0x67] else 0x80


def transmit(conn, apdu):
    data, sw1, sw2 = conn.transmit(apdu)
    response = bytearray(data)
    while sw1 == 0x61:
        data, sw1, sw2 = conn.transmit([0x00, 0xC0, 0x00, 0x00, sw2])
        response.extend(data)
    if (sw1, sw2) != (0x90, 0x00):
        raise RuntimeError(f"SW={sw1:02X}{sw2:02X}")
    return bytes(response)


def read_photo(conn, cla):
    """Read the card portrait into memory; unsupported or malformed photos are optional."""
    photo = bytearray()
    try:
        for part in range(1, PHOTO_PARTS + 1):
            photo.extend(transmit(conn, [cla, 0xB0, part, 0x7C - part, 0x02, 0x00, PHOTO_PART_BYTES]))
            if len(photo) > MAX_PHOTO_BYTES:
                return None
            if photo.endswith(b"\xff\xd9"):
                break
    except Exception:
        return None

    # บัตรบางใบเติมช่องว่าง/ไบต์ศูนย์ให้ครบทุก block หลัง JPEG EOI
    photo = photo.rstrip(b"\x00 ")
    if len(photo) < 4 or not photo.startswith(b"\xff\xd8") or not photo.endswith(b"\xff\xd9"):
        return None
    return base64.b64encode(photo).decode("ascii")


def read_card():
    rs = reader_list()
    if not rs:
        raise RuntimeError("no_reader")
    conn = rs[0].createConnection()
    try:
        conn.connect()
        try:
            _, sw1, sw2 = conn.transmit(SELECT)
        except Exception as exc:
            raise RuntimeError("card_unresponsive") from exc
        if sw1 not in (0x90, 0x61):
            raise RuntimeError("not_thai_id")
        cla = read_cla(conn.getATR())

        def read_field(offset, length):
            return decode_thai(transmit(conn, [cla, 0xB0, offset >> 8, offset & 0xFF, 0x02, 0x00, length]))

        try:
            cid = read_field(*FIELDS["cid"])
            if not valid_cid(cid):
                raise RuntimeError("read_failed")
            name = read_field(*FIELDS["th_name"])
            address = read_field(*FIELDS["address"])
            photo = read_photo(conn, cla)
            return {
                "citizenId": cid,
                "citizenIdValid": True,
                "th": parse_name(name),
                "address": parse_address(address),
                "photo": {"mimeType": "image/jpeg", "base64": photo} if photo else None,
            }
        except RuntimeError:
            raise
        except Exception as exc:                      # ดึงบัตรออกกลางคัน ฯลฯ
            raise RuntimeError("read_failed") from exc
    except NoCardException as exc:
        raise RuntimeError("no_card") from exc
    except CardConnectionException as exc:
        text = str(exc).lower()
        code = "card_unresponsive" if "unresponsive" in text or "80100066" in text else "read_failed"
        raise RuntimeError(code) from exc
    finally:
        try:
            conn.disconnect()
        except Exception:
            pass


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    # ---- ตรวจที่มาของคำขอ ----
    def host_ok(self):
        """กัน DNS rebinding: Host ต้องเป็น loopback พร้อมพอร์ตของตัวกลางนี้เท่านั้น"""
        port = self.server.server_port
        return (self.headers.get("Host") or "").lower() in {f"127.0.0.1:{port}", f"localhost:{port}"}

    def origin_ok(self):
        return self.headers.get("Origin") in self.server.allowed_origins

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        origin = self.headers.get("Origin")
        if origin in self.server.allowed_origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if not (self.host_ok() and self.origin_ok()):
            self.send_json(403, {"error": "forbidden"})
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        if self.headers.get("Access-Control-Request-Private-Network"):
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self.host_ok():
            self.send_json(403, {"error": "forbidden"})
            return
        if self.path == "/health":                      # ไม่มีข้อมูลบัตร เปิดตรวจจากเบราว์เซอร์ได้
            self.send_json(200, {"ok": True})
            return
        if self.path not in ("/status", "/read"):
            self.send_json(404, {"error": "not_found"})
            return
        if not self.origin_ok():                        # เว็บอื่น/โปรแกรมที่ไม่ส่ง Origin ห้ามดึงข้อมูล
            self.send_json(403, {"error": "forbidden"})
            return
        if self.path == "/status":
            with PCSC_LOCK:
                items = [{"reader": str(r), "flags": reader_status(r)} for r in reader_list()]
            self.send_json(200, {"ok": True, "readers": items})
            return
        try:
            with PCSC_LOCK:
                card = read_card()
            self.send_json(200, card)
        except RuntimeError as exc:
            self.send_json(409, {"error": str(exc)})


class BridgeServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, handler, allowed_origins):
        super().__init__(addr, handler)
        self.allowed_origins = set(allowed_origins)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--origin", action="append", default=[],
                        help="ที่มาของเว็บที่อนุญาต เช่น http://127.0.0.1:8080 (ใส่ซ้ำได้)")
    args = parser.parse_args()
    origins = ALLOWED_ORIGINS | {o.rstrip("/") for o in args.origin}
    server = BridgeServer(("127.0.0.1", args.port), Handler, origins)
    print(f"Card bridge listening on http://127.0.0.1:{args.port}")
    print("Allowed web origins: " + ", ".join(sorted(origins)))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
