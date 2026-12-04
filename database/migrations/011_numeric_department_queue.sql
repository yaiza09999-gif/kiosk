-- ใช้เลขคิว 3 หลักเท่านั้น โดยอนุญาตเลขเดียวกันในคนละแผนก
ALTER TABLE appointments
  DROP INDEX uq_appointment_daily_queue,
  ADD UNIQUE KEY uq_appointment_daily_queue (appointment_date, department_id, queue_number);

UPDATE appointments
SET queue_number=REGEXP_REPLACE(queue_number,'[^0-9]','')
WHERE queue_number REGEXP '[^0-9]';
