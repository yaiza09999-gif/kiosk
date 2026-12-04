// Local gateway only; secrets and HTTPS upstream configuration stay server-side.
// ใช้ same-origin โดยปริยาย; ห้ามใส่รหัสผ่านหรือ secret ไว้ในไฟล์ฝั่งเว็บ
window.HOSPITAL_API_CONFIG = Object.freeze({
  baseUrl: '/api/v1',
  allowMock: false,
  timeoutMs: 10000
});
