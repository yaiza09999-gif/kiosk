-- MediQueue registration records, not hospital HN / HIS records.
CREATE TABLE IF NOT EXISTS kiosk_patients (
  id CHAR(36) PRIMARY KEY,
  identifier_hash CHAR(64) NOT NULL UNIQUE,
  profile_encrypted TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
