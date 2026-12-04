USE hospital_queue;

ALTER TABLE appointments
  ADD COLUMN called_at TIMESTAMP(6) NULL AFTER check_in_distance_m,
  ADD COLUMN call_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER called_at;
