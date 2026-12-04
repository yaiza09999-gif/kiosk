USE hospital_queue;

ALTER TABLE appointments
  MODIFY COLUMN called_at TIMESTAMP(6) NULL;
