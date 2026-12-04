USE hospital_queue;

ALTER TABLE appointments
  MODIFY COLUMN status ENUM('confirmed','checked_in','in_exam','completed','cancelled') NOT NULL DEFAULT 'confirmed';
