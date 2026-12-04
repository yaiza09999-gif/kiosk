-- Optional patient identifiers; existing appointments remain valid with NULL fields.
-- The application encrypts full values before inserting them.
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS patient_identifier_type ENUM('hn','national_id','passport') NULL AFTER patient_name,
  ADD COLUMN IF NOT EXISTS patient_identifier_encrypted VARCHAR(255) NULL AFTER patient_identifier_type,
  ADD COLUMN IF NOT EXISTS patient_identifier_hash CHAR(64) NULL AFTER patient_identifier_encrypted,
  ADD COLUMN IF NOT EXISTS patient_identifier_last4 VARCHAR(4) NULL AFTER patient_identifier_hash;
