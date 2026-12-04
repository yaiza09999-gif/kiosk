USE hospital_queue;

ALTER TABLE appointments
  ADD COLUMN checked_in_at TIMESTAMP NULL AFTER status,
  ADD COLUMN check_in_latitude DECIMAL(10,7) NULL AFTER checked_in_at,
  ADD COLUMN check_in_longitude DECIMAL(10,7) NULL AFTER check_in_latitude,
  ADD COLUMN check_in_accuracy_m DECIMAL(8,2) NULL AFTER check_in_longitude,
  ADD COLUMN check_in_distance_m DECIMAL(8,2) NULL AFTER check_in_accuracy_m;
