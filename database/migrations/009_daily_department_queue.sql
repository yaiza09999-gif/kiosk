-- เลขคิวแยกตามแผนกและเริ่มใหม่ทุกวัน เช่น MED001, PED001
ALTER TABLE appointments
  DROP INDEX queue_number,
  ADD UNIQUE KEY uq_appointment_daily_queue (appointment_date, queue_number);
