#!/usr/bin/env python3
"""
ขั้นตอนที่ 1b: วินิจฉัยว่า "เจอเครื่องอ่านแต่ไม่เจอชิป" เกิดจากอะไร
- ไม่อ่านข้อมูลส่วนบุคคลใด ๆ (แค่ ATR และเช็กว่ามี applet บัตรประชาชนไหม)
- ผลลัพธ์บันทึกที่ diagnose.log

วิธีรัน:  python 1b_diagnose.py            (รอดูบัตร 20 วินาที)
         python 1b_diagnose.py --wait 60   (ให้เวลาเสียบบัตรนานขึ้น)
"""
import argparse
import sys
import time
from datetime import datetime

try:
    from smartcard.System import readers
    from smartcard.Exceptions import (
        CardConnectionException, ListReadersException, NoCardException)
except ImportError:
    sys.exit("ยังไม่ได้ติดตั้ง pyscard  ->  pip install pyscard")

LOG = "diagnose.log"
SELECT_THAI_ID = [0x00, 0xA4, 0x04, 0x00, 0x08, 0xA0, 0x00, 0x00, 0x00, 0x54, 0x48, 0x00, 0x01]


def out(msg=""):
    print(msg)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(msg + "\n")


def hexs(b):
    return " ".join(f"{x:02X}" for x in b)


def probe(reader):
    """คืน (สถานะ, คำอธิบาย) ของเครื่องอ่านหนึ่งตัว ณ ตอนนี้"""
    conn = reader.createConnection()
    try:
        conn.connect()  # ลองทั้ง T=0 และ T=1
    except NoCardException:
        return "NO_CARD", "เครื่องอ่านไม่เห็นบัตรเลย (เสียบไม่สุด / ชิปไม่สัมผัสหน้าสัมผัส / ฟิล์มคลุมช่อง / เครื่องอ่านเสีย)"
    except CardConnectionException as e:
        text = str(e)
        if "unresponsive" in text.lower() or "0x80100066" in text or "0x8010002F" in text:
            return "UNRESPONSIVE", ("เครื่องรู้ว่ามีบัตรแต่ชิปไม่ตอบสนอง -> มักเป็นหน้าสัมผัสสกปรก/เสียบกลับด้าน/"
                                    f"บัตรชิปเสีย/ไฟ USB ไม่พอ  [{text}]")
        if "sharing violation" in text.lower() or "0x8010000B" in text:
            return "BUSY", f"มีโปรแกรมอื่นจองเครื่องอ่านอยู่ (ปิดโปรแกรมอ่านบัตรอื่น เช่น โปรแกรมของ สปสช./ThaiID)  [{text}]"
        return "CONNECT_ERROR", f"เชื่อมต่อบัตรไม่ได้  [{text}]"

    try:
        atr = conn.getATR()
        info = [f"ATR = {hexs(atr)}"]
        try:
            _, sw1, sw2 = conn.transmit(SELECT_THAI_ID)
            if sw1 == 0x90 or sw1 == 0x61:
                info.append(f"SELECT applet บัตรประชาชน สำเร็จ (SW={sw1:02X}{sw2:02X}) -> นี่คือบัตรประชาชนไทยที่อ่านได้")
                status = "OK_THAI_ID"
            else:
                info.append(f"SELECT applet บัตรประชาชน ไม่ผ่าน (SW={sw1:02X}{sw2:02X}) -> บัตรนี้ไม่ใช่บัตรประชาชนไทย หรือชิปรุ่นที่ต่างไป")
                status = "NOT_THAI_ID"
        except Exception as e:  # noqa: BLE001
            info.append(f"ส่งคำสั่ง SELECT ไม่สำเร็จ: {e}")
            status = "CARD_SEEN"
        return status, "\n      ".join(info)
    finally:
        try:
            conn.disconnect()
        except Exception:  # noqa: BLE001
            pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wait", type=int, default=20, help="วินาทีที่รอให้เสียบ/ขยับบัตร (ค่าเริ่มต้น 20)")
    args = ap.parse_args()

    out(f"\n=== {datetime.now().isoformat(timespec='seconds')} ===")

    try:
        rs = readers()
    except ListReadersException as e:
        out(f"[X] ถาม PC/SC ไม่ได้: {e}")
        out("    -> Windows: เปิด services.msc แล้วสตาร์ท 'Smart Card' (SCardSvr) / Linux: sudo systemctl start pcscd")
        return 1

    if not rs:
        out("[X] ไม่พบเครื่องอ่านบัตรในระบบ PC/SC")
        out("    -> เสียบ USB ใหม่/เปลี่ยนพอร์ต/ติดตั้งไดรเวอร์ CCID ของเครื่องอ่าน (ดู Device Manager หมวด Smart card readers)")
        return 1

    out(f"[/] พบเครื่องอ่าน {len(rs)} ตัว:")
    for i, r in enumerate(rs):
        out(f"    [{i}] {r}")

    out(f"\nเสียบบัตรประชาชนค้างไว้ (หงายชิปขึ้น ดันสุด) กำลังตรวจนาน {args.wait} วินาที... ลองขยับบัตรเข้าออกได้")
    last = {}
    ok = False
    end = time.time() + args.wait
    while time.time() < end:
        for r in rs:
            status, text = probe(r)
            if last.get(str(r)) != status:
                last[str(r)] = status
                out(f"  [{datetime.now().strftime('%H:%M:%S')}] {r}\n      {status}: {text}")
            ok = ok or status == "OK_THAI_ID"
        if ok:
            break
        time.sleep(1)

    out("\n=== สรุป ===")
    if ok:
        out("ระบบเห็นชิปบัตรประชาชนแล้ว -> ไปขั้นตอนที่ 2 (python 2_read_thai_id.py)")
        return 0
    out("ยังไม่ผ่าน: ดูบรรทัด status ด้านบนว่าติดที่ NO_CARD / UNRESPONSIVE / BUSY / NOT_THAI_ID แล้วส่ง diagnose.log มาให้ผม")
    return 2


if __name__ == "__main__":
    sys.exit(main())
