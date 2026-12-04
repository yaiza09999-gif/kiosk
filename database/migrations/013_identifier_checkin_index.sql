-- Requires migration 012. Speeds up lookup without decrypting stored identifiers.
CREATE INDEX IF NOT EXISTS idx_identifier_checkin
  ON appointments (patient_identifier_hash, appointment_date, status);
