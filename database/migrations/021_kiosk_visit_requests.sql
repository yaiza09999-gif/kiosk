-- Patient-reported reasons only; not automated clinical triage.
CREATE TABLE IF NOT EXISTS kiosk_visit_requests (
  id CHAR(36) PRIMARY KEY,
  patient_id CHAR(36) NOT NULL,
  visit_date DATE NOT NULL,
  reason_encrypted TEXT NOT NULL,
  appointment_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_kiosk_visit_patient_date (patient_id,visit_date),
  CONSTRAINT fk_kiosk_visit_patient FOREIGN KEY (patient_id) REFERENCES kiosk_patients(id),
  CONSTRAINT fk_kiosk_visit_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id)
) ENGINE=InnoDB;
