USE hospital_queue;

ALTER TABLE appointments
  ADD COLUMN symptoms VARCHAR(500) NOT NULL DEFAULT '' AFTER patient_name;
