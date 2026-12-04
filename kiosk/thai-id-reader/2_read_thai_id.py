#!/usr/bin/env python3
"""
ขั้นตอนที่ 2: อ่านข้อมูลบัตรประชาชนไทยผ่านเครื่องอ่าน PC/SC แล้วพิมพ์เป็น JSON

  python 2_read_thai_id.py            อ่านครั้งเดียว (รอเสียบบัตรสูงสุด 30 วินาที)
  python 2_read_thai_id.py --mask     ปิดบังเลขบัตรตอนแสดง (ใช้ตอนทดสอบต่อหน้าคนอื่น)
  python 2_read_thai_id.py --watch    วนรอเรื่อย ๆ อ่านทุกครั้งที่เสียบบัตรใหม่ (ไว้ใช้ต่อ WebSocket ในขั้นถัดไป)

อ่านเฉพาะข้อมูลที่โปรเจ็คหลักต้องใช้ ไม่อ่านรูปถ่าย และไม่เขียนข้อมูลลงไฟล์/log
"""
import argparse
import json
import re
import sys
import time

try:
    from smartcard.System import readers
    from smartcard.Exceptions import (
        CardConnectionException, ListReadersException, NoCardException)
except ImportError:
    sys.exit("ยังไม่ได้ติดตั้ง pyscard  ->  pip install pyscard")

SELECT_APPLET = [0x00, 0xA4, 0x04, 0x00, 0x08, 0xA0, 0x00, 0x00, 0x00, 0x54, 0x48, 0x00, 0x01]

# ชื่อฟิลด์: (offset บนชิป, ความยาว)
FIELDS = {
    "cid":     (0x0004, 0x0D),
    "th_name": (0x0011, 0x64),
    "en_name": (0x0075, 0x64),
    "birth":   (0x00D9, 0x08),
    "gender":  (0x00E1, 0x01),
    "issuer":  (0x00F6, 0x64),
    "issue":   (0x0167, 0x08),
    "expire":  (0x016F, 0x08),
    "address": (0x1579, 0x64),
}


class CardError(Exception):
    pass


# ---------- ตัวช่วยแปลงข้อมูล (ไม่ต้องใช้ฮาร์ดแวร์) ----------
def decode_thai(data):
    """ข้อมูลบนบัตรเป็น TIS-620 เติมช่องว่างท้ายข้อความ"""
    return bytes(data).decode("tis-620", errors="replace").replace("\x00", "").strip()


def valid_cid(cid):
    if len(cid) != 13 or not cid.isdigit():
        return False
    s = sum(int(cid[i]) * (13 - i) for i in range(12))
    return (11 - s % 11) % 10 == int(cid[12])


def be_to_iso(yyyymmdd):
    """วันที่บนบัตรเป็น พ.ศ. รูปแบบ YYYYMMDD -> ISO ค.ศ. (ถ้าวัน/เดือนเป็น 00 จะคงไว้)"""
    if len(yyyymmdd) != 8 or not yyyymmdd.isdigit():
        return yyyymmdd
    return f"{int(yyyymmdd[:4]) - 543:04d}-{yyyymmdd[4:6]}-{yyyymmdd[6:]}"


def parse_name(raw):
    """คำนำหน้า#ชื่อ#ชื่อกลาง#นามสกุล"""
    parts = [p.strip() for p in raw.split("#")]
    parts += [""] * (4 - len(parts))
    return {"prefix": parts[0], "first": parts[1], "middle": parts[2], "last": parts[3]}


_PREFIXES = {
    "tambon": ("ตำบล", "ต.", "แขวง"),
    "amphoe": ("อำเภอ", "อ.", "เขต"),
    "province": ("จังหวัด", "จ."),
}


def _strip_prefix(text, prefixes):
    for p in prefixes:
        if text.startswith(p):
            return text[len(p):].strip()
    return None


_MOO_RE = re.compile(r"^(?:หมู่ที่|หมู่\s*ที่|ม\.)\s*\d")   # "หมู่ที่ 4" = เลขหมู่ ไม่ใช่ "หมู่บ้าน..."


def parse_address(raw):
    """
    ที่อยู่บนบัตรคั่นด้วย # เช่น  12/3#หมู่ที่ 4#หมู่บ้านสุขใจ#ตำบลบ้านกอก#อำเภอจัตุรัส#จังหวัดชัยภูมิ
    คืน house / moo (หมู่ที่) / village (หมู่บ้าน) / other (ซอย ถนน ฯลฯ) / tambon / amphoe / province / raw
    """
    parts = [p.strip() for p in raw.split("#") if p.strip()]
    res = {"house": "", "moo": "", "village": "", "other": "",
           "tambon": "", "amphoe": "", "province": "", "raw": raw}
    other = []
    for i, p in enumerate(parts):
        hit = False
        for key, prefixes in _PREFIXES.items():
            v = _strip_prefix(p, prefixes)
            if v is not None and not res[key]:
                res[key] = v
                hit = True
                break
        if hit:
            continue
        if _MOO_RE.match(p) and not res["moo"]:
            res["moo"] = p
        elif p.startswith("หมู่บ้าน") and not res["village"]:
            res["village"] = p
        elif i == 0 and not res["house"]:
            res["house"] = p
        else:
            other.append(p)          # ซอย ถนน ฯลฯ
    if not res["province"] and other and "กรุงเทพ" in other[-1]:
        res["province"] = other.pop()
    res["other"] = " ".join(other)
    return res


def parse_card(fields):
    """fields = {ชื่อฟิลด์: ข้อความที่ถอดรหัสแล้ว}"""
    cid = fields["cid"]
    gender = {"1": "M", "2": "F"}.get(fields["gender"], fields["gender"])
    return {
        "citizenId": cid,
        "citizenIdValid": valid_cid(cid),
        "th": parse_name(fields["th_name"]),
        "en": parse_name(fields["en_name"]),
        "birthDate": be_to_iso(fields["birth"]),
        "gender": gender,
        "issuer": fields["issuer"],
        "issueDate": be_to_iso(fields["issue"]),
        "expireDate": be_to_iso(fields["expire"]),
        "address": parse_address(fields["address"]),
    }


# ---------- คุยกับบัตร ----------
def connect(reader):
    conn = reader.createConnection()
    try:
        conn.connect()
    except NoCardException:
        raise CardError("NO_CARD")
    except CardConnectionException as e:
        raise CardError(f"CONNECT_ERROR: {e}")
    return conn


def transmit(conn, apdu):
    data, sw1, sw2 = conn.transmit(apdu)
    if sw1 == 0x61:                                  # T=0: ต้องขอข้อมูลต่อด้วย GET RESPONSE
        data, sw1, sw2 = conn.transmit([0x00, 0xC0, 0x00, 0x00, sw2])
    if (sw1, sw2) != (0x90, 0x00):
        raise CardError(f"คำสั่งถูกปฏิเสธ SW={sw1:02X}{sw2:02X}")
    return data


def read_card(conn):
    atr = conn.getATR()
    cla = 0x00 if list(atr[:2]) == [0x3B, 0x67] else 0x80     # บัตรรุ่น ATR 3B67 ใช้ CLA 00
    try:
        _, sw1, sw2 = conn.transmit(SELECT_APPLET)
    except Exception as e:  # noqa: BLE001
        raise CardError(f"SELECT ล้มเหลว: {e}")
    if sw1 not in (0x90, 0x61):
        raise CardError(f"ไม่ใช่บัตรประชาชนไทย (SW={sw1:02X}{sw2:02X})")

    raw = {}
    for name, (offset, length) in FIELDS.items():
        apdu = [cla, 0xB0, offset >> 8, offset & 0xFF, 0x02, 0x00, length]
        raw[name] = decode_thai(transmit(conn, apdu))
    return parse_card(raw)


def mask(card):
    c = card["citizenId"]
    card["citizenId"] = "*" * 9 + c[-4:]
    return card


def pick_reader():
    try:
        rs = readers()
    except ListReadersException:
        raise CardError("บริการ Smart Card ไม่ทำงาน (Windows: เปิด SCardSvr / Linux: pcscd)")
    if not rs:
        raise CardError("ไม่พบเครื่องอ่านบัตร")
    return rs[0]


def read_once(timeout):
    reader = pick_reader()
    end = time.time() + timeout
    shown = False
    while True:
        try:
            conn = connect(reader)
            try:
                return read_card(conn)
            finally:
                try:
                    conn.disconnect()
                except Exception:  # noqa: BLE001
                    pass
        except CardError as e:
            if str(e) != "NO_CARD" and not str(e).startswith("CONNECT_ERROR"):
                raise
            if not shown:
                print("รอบัตร... (หงายชิปขึ้น ดันสุด)", file=sys.stderr)
                shown = True
            if time.time() > end:
                raise CardError(f"หมดเวลารอบัตร ({e}) -> รัน 1b_diagnose.py เพื่อดูสาเหตุ")
            time.sleep(0.7)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mask", action="store_true", help="ปิดบังเลขบัตรในผลลัพธ์")
    ap.add_argument("--watch", action="store_true", help="วนอ่านทุกครั้งที่เสียบบัตรใหม่")
    ap.add_argument("--timeout", type=int, default=30)
    args = ap.parse_args()

    def emit(card):
        print(json.dumps(mask(card) if args.mask else card, ensure_ascii=False, indent=2), flush=True)

    try:
        if not args.watch:
            emit(read_once(args.timeout))
            return 0
        print("โหมด watch: Ctrl+C เพื่อหยุด", file=sys.stderr)
        while True:
            emit(read_once(10 ** 9))
            print("--- เอาบัตรออกเพื่ออ่านใบถัดไป ---", file=sys.stderr)
            reader = pick_reader()
            while True:                                  # รอจนเอาบัตรออก
                try:
                    connect(reader).disconnect()
                    time.sleep(0.5)
                except CardError:
                    break
    except CardError as e:
        print(f"[X] {e}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
