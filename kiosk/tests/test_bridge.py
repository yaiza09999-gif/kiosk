# รัน: python tests/test_bridge.py  (ใช้เครื่องอ่านและบัตรจำลอง ไม่ต้องมีฮาร์ดแวร์/pyscard)
import os, sys, types, importlib.util, threading, http.client, json, time
# --- stub pyscard (ไม่มีฮาร์ดแวร์ใน sandbox) ---
m=types.ModuleType('smartcard'); s=types.ModuleType('smartcard.System'); e=types.ModuleType('smartcard.Exceptions')
for n in ['CardConnectionException','ListReadersException','NoCardException']: setattr(e,n,type(n,(Exception,),{}))
s.readers=lambda:[]
sys.modules.update({'smartcard':m,'smartcard.System':s,'smartcard.Exceptions':e})
spec=importlib.util.spec_from_file_location('b',os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','card_bridge.py')); b=importlib.util.module_from_spec(spec); spec.loader.exec_module(b)

def pad(t,n): return list(t.encode('tis-620').ljust(n))
body='110170020345'; sm=sum(int(body[i])*(13-i) for i in range(12)); CID=body+str((11-sm%11)%10)
ADDR='12/3#หมู่ที่ 4#หมู่บ้านสุขใจ#ซอยสุขใจ 2#ตำบลบ้านกอก#อำเภอจัตุรัส#จังหวัดชัยภูมิ'
DATA={0x0004:pad(CID,13),0x0011:pad('นาย#สมชาย##ใจดี',100),0x1579:pad(ADDR,100)}

class FakeConn:
    def __init__(self, atr, need_cla): self.atr=atr; self.need_cla=need_cla; self.pending=None; self.connected=False; self.log=[]
    def connect(self): self.connected=True
    def disconnect(self): self.connected=False
    def getATR(self): return self.atr
    def transmit(self, apdu):
        self.log.append(apdu)
        if apdu[:2]==[0x00,0xA4]: return [],0x61,0x0A
        if apdu[1]==0xB0:
            if apdu[0]!=self.need_cla: return [],0x6E,0x00     # CLA ผิด -> ปฏิเสธ
            off=(apdu[2]<<8)|apdu[3]; self.pending=DATA[off][:apdu[6]]; return [],0x61,apdu[6]
        if apdu[:2]==[0x00,0xC0]: return self.pending,0x90,0x00
        return [],0x6D,0x00
class FakeReader:
    def __init__(self,atr,cla): self.atr=atr; self.cla=cla
    def createConnection(self): return FakeConn(self.atr,self.cla)
    def __str__(self): return 'Fake Reader 0'

ok=True
def check(name,cond):
    global ok; ok&=bool(cond); print(('PASS' if cond else 'FAIL'),name)

# 1) อ่านบัตรทั้ง 2 รุ่น ATR
for atr,cla in [([0x3B,0x79,0x96,0,0,0x54,0x48],0x80),([0x3B,0x67,0,0],0x00)]:
    b.reader_list=lambda a=atr,c=cla:[FakeReader(a,c)]
    r=b.read_card()
    check(f'read_card ATR={atr[:2]} CLA={cla:02X}', r['citizenId']==CID and r['th']['first']=='สมชาย' and r['th']['last']=='ใจดี')
a=r['address']
# 2) ที่อยู่
check('moo ไม่ถูกหมู่บ้านทับ', a['moo']=='หมู่ที่ 4' and a['village']=='หมู่บ้านสุขใจ' and a['house']=='12/3' and a['other']=='ซอยสุขใจ 2')
check('tambon/amphoe/province', (a['tambon'],a['amphoe'],a['province'])==('บ้านกอก','จัตุรัส','ชัยภูมิ'))
p=b.parse_address('99#หมู่บ้านสุขใจ#ตำบลบ้านกอก#อำเภอจัตุรัส#จังหวัดชัยภูมิ'); check('มีแต่หมู่บ้าน ไม่มีเลขหมู่', p['moo']=='' and p['village']=='หมู่บ้านสุขใจ')
p=b.parse_address('5#ซอยสุขุมวิท 3#แขวงคลองเตย#เขตคลองเตย#กรุงเทพมหานคร'); check('กทม.', (p['tambon'],p['amphoe'],p['province'])==('คลองเตย','คลองเตย','กรุงเทพมหานคร'))
p=b.parse_address('7#ม.3#ต.หนองโดน#อ.จัตุรัส#จ.ชัยภูมิ'); check('ตัวย่อ ม./ต./อ./จ.', p['moo']=='ม.3' and (p['tambon'],p['amphoe'],p['province'])==('หนองโดน','จัตุรัส','ชัยภูมิ'))
# 3) บัตรเลขผิด / ไม่ใช่บัตรประชาชน
DATA[0x0004]=pad('1234567890123',13)
try: b.read_card(); check('cid ผิด checksum ต้อง read_failed',False)
except RuntimeError as ex: check('cid ผิด checksum -> read_failed', str(ex)=='read_failed')
DATA[0x0004]=pad(CID,13)
# 4) สถานะ: วิธีสำรองเมื่อไม่มี scard
class R2:
    def __init__(s,exc): s.exc=exc
    def createConnection(s):
        c=FakeConn([0x3B],0x80)
        if s.exc: 
            def bad(): raise s.exc
            c.connect=bad
        return c
    def __str__(s): return 'R2'
E=sys.modules['smartcard.Exceptions']
check('status: มีบัตรตอบปกติ', b.reader_status(R2(None))==['present'])
check('status: ไม่มีบัตร', b.reader_status(R2(E.NoCardException('x')))==[])
check('status: mute (0x80100066)', b.reader_status(R2(E.CardConnectionException('reset 0x80100066')))==['present','mute'])
check('status: exclusive', b.reader_status(R2(E.CardConnectionException('Sharing violation 0x8010000B')))==['present','exclusive'])
# 5) สถานะผ่าน scard (stub)
sc=types.ModuleType('smartcard.scard')
for k,v in dict(SCARD_STATE_PRESENT=0x20,SCARD_STATE_MUTE=0x200,SCARD_STATE_UNPOWERED=0x400,SCARD_STATE_EXCLUSIVE=0x80,SCARD_STATE_UNAWARE=0,SCARD_SCOPE_USER=0,SCARD_S_SUCCESS=0).items(): setattr(sc,k,v)
EV={'v':0x20|0x200}
sc.SCardEstablishContext=lambda scope:(0,'ctx'); sc.SCardReleaseContext=lambda c:0
sc.SCardGetStatusChange=lambda ctx,t,st:(0,[(st[0][0],EV['v'],[])])
sys.modules['smartcard.scard']=sc; m.scard=sc
check('status ผ่าน scard: present+mute', b.reader_status(R2(None))==['present','mute'])
EV['v']=0; check('status ผ่าน scard: ไม่มีบัตร', b.reader_status(R2(None))==[])
del sys.modules['smartcard.scard']; del m.scard

# 6) HTTP: Origin / Host
b.reader_list=lambda:[FakeReader([0x3B,0x79],0x80)]
srv=b.BridgeServer(('127.0.0.1',0),b.Handler,b.ALLOWED_ORIGINS); port=srv.server_port
threading.Thread(target=srv.serve_forever,daemon=True).start(); time.sleep(.2)
def req(path,method='GET',origin=None,host=None):
    c=http.client.HTTPConnection('127.0.0.1',port); c.putrequest(method,path,skip_host=True)
    c.putheader('Host',host or f'127.0.0.1:{port}')
    if origin: c.putheader('Origin',origin)
    c.endheaders(); r=c.getresponse(); d=r.read(); return r.status,dict(r.getheaders()),d
G='http://127.0.0.1:5500'
st,h,d=req('/health'); check('/health เปิดได้ไม่ต้อง Origin', st==200)
st,h,d=req('/read'); check('/read ไม่มี Origin -> 403', st==403 and CID.encode() not in d)
st,h,d=req('/read',origin='http://evil.example'); check('/read Origin แปลกปลอม -> 403 ไม่มี ACAO', st==403 and 'Access-Control-Allow-Origin' not in h and CID.encode() not in d)
st,h,d=req('/read',origin=G,host='evil.example:80'); check('/read Host แปลก (DNS rebinding) -> 403', st==403 and CID.encode() not in d)
st,h,d=req('/read',origin=G); j=json.loads(d); check('/read Origin ถูก -> 200 + ACAO', st==200 and h.get('Access-Control-Allow-Origin')==G and j['citizenId']==CID)
st,h,d=req('/status',origin=G); check('/status Origin ถูก -> 200', st==200 and json.loads(d)['ok'])
st,h,d=req('/status',method='OPTIONS',origin='http://evil.example'); check('OPTIONS Origin แปลก -> 403', st==403 and 'Access-Control-Allow-Origin' not in h)
st,h,d=req('/status',method='OPTIONS',origin=G); check('OPTIONS Origin ถูก -> 204', st==204 and h.get('Access-Control-Allow-Origin')==G)
st,h,d=req('/nope',origin=G); check('path แปลก -> 404', st==404)
print('\nALL PASS' if ok else '\nHAS FAILURES')
