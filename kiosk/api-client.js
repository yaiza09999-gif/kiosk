/* ตัวเชื่อม API ฝั่งหน้าเว็บ — response contract เป็นฉบับร่าง รอปรับตาม API จริง */
(() => {
  const config = window.HOSPITAL_API_CONFIG ?? {};
  const params = new URLSearchParams(location.search);
  // Only a server-marked demo environment can enable client simulation.
  const mode = config.allowMock === true && params.get('backend') === 'mock' ? 'mock' : 'api';
  const demoQueues = new Map();

  async function request(path, body) {
    const baseUrl = String(config.baseUrl ?? '').replace(/\/$/, '');
    if (!baseUrl) throw new Error('api_not_configured');
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(config.timeoutMs ?? 10000),
      body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || 'api_request_failed'), { code: result.code, status: response.status });
    return result;
  }

  const api = {
    mode,
    async getConfig() {
      if (mode === 'mock') return { triageApproved: true, departments: [] };
      const response = await fetch(`${config.baseUrl}/config`, { cache: 'no-store', signal: AbortSignal.timeout(config.timeoutMs ?? 10000) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(result.error || 'api_not_configured'), { code: result.code, status: response.status });
      return result;
    },
    async getAppointments(patientId, scope = 'today') {
      if (mode === 'mock') return [];
      return (await request('/appointments/lookup', { patientId, scope })).rows;
    },
    async saveVisitReason(patientId, reason, departmentCode = null) {
      if (mode === 'mock') return { status: 'checked_in', queueNumber: '001', department: { code: departmentCode || 'MED', name: 'อายุรกรรม' } };
      return request('/visit-requests', { patientId, reason, ...(departmentCode ? { departmentCode } : {}) });
    },
    async getAvailability(patientId, departmentCode) {
      return request('/availability', { patientId, departmentCode });
    },
    async checkIn(patientId, appointmentId) {
      const settings = await api.getConfig();
      let coordinates = {};
      if (!settings.hasFixedLocation && settings.requiresBrowserLocation !== false) {
        const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }));
        coordinates = { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
      }
      return request('/check-ins', { patientId, appointmentId, ...coordinates });
    },
    async registerPatient(data) {
      if (mode === 'mock') return { patientId: 'DEMO-PATIENT-001', reference: `DEMO-${Math.floor(1000 + Math.random() * 9000)}` };
      const result = await request('/patients', data);
      if (!result.patientId || !result.reference) throw new Error('api_invalid_response');
      return result;
    },
    async lookupPatient(key, cardName = null) {
      if (mode === 'mock') {
        if (params.has('none')) return null;
        return { patientId: 'DEMO-PATIENT-001', name: 'สมชาย ใจดี (ข้อมูลทดลอง)', hn: 'HN-DEMO' };
      }
      const payload = cardName?.first ? { key, cardName: { first: cardName.first, last: cardName.last || '' } } : { key };
      const result = await request('/patients/lookup', payload);
      return result.patient ?? null;
    },
    async updatePatientPhone(patientId, phone) {
      if (mode === 'mock') return { ok: true, phone };
      return request('/patients/phone', { patientId, phone });
    },
    async findExisting(data) {
      if (mode === 'mock') return params.has('dup') ? [{ patientId: 'DEMO-PATIENT-001', hn: 'HN-DEMO' }] : [];
      const result = await request('/patients/duplicate-check', { citizenId: data.citizenId });
      if (!Array.isArray(result.matches)) throw new Error('api_invalid_response');
      return result.matches;
    },
    async createDepartmentBooking({ patientId, departmentCode, date, time, symptoms }) {
      if (!patientId || !departmentCode) throw new Error('booking_data_required');
      if (mode === 'mock') {
        const next = (demoQueues.get(departmentCode) ?? 0) + 1;
        demoQueues.set(departmentCode, next);
        return { queueNo: `${departmentCode}-${String(next).padStart(3, '0')}`, bookedAt: new Date().toISOString() };
      }
      const result = await request('/appointments', { patientId, departmentCode, date, time, symptoms });
      if (!result.queueNumber || !result.ticket) throw new Error('api_invalid_response');
      return { ...result, queueNo: result.queueNumber, bookedAt: result.ticket.issuedAt };
    }
  };

  window.HospitalApi = Object.freeze(api);
})();
