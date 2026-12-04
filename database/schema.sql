CREATE DATABASE IF NOT EXISTS hospital_queue CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE hospital_queue;

CREATE TABLE departments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL UNIQUE,
  code VARCHAR(10) NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- These are local MediQueue registrations; no hospital HN is generated.
CREATE TABLE kiosk_patients (
  id CHAR(36) PRIMARY KEY,
  identifier_hash CHAR(64) NOT NULL UNIQUE,
  profile_encrypted TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE appointments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  queue_number VARCHAR(20) NOT NULL,
  department_id INT UNSIGNED NOT NULL,
  patient_name VARCHAR(180) NOT NULL,
  patient_identifier_type ENUM('hn','national_id','passport') NULL,
  patient_identifier_encrypted VARCHAR(255) NULL,
  patient_identifier_hash CHAR(64) NULL,
  patient_identifier_last4 VARCHAR(4) NULL,
  symptoms VARCHAR(500) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  appointment_date DATE NOT NULL,
  appointment_time TIME NOT NULL,
  status ENUM('confirmed','checked_in','in_exam','completed','cancelled') NOT NULL DEFAULT 'confirmed',
  checked_in_at TIMESTAMP NULL,
  check_in_latitude DECIMAL(10,7) NULL,
  check_in_longitude DECIMAL(10,7) NULL,
  check_in_accuracy_m DECIMAL(8,2) NULL,
  check_in_distance_m DECIMAL(8,2) NULL,
  called_at TIMESTAMP(6) NULL,
  call_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_department FOREIGN KEY (department_id) REFERENCES departments(id),
  UNIQUE KEY uq_appointment_daily_queue (appointment_date, department_id, queue_number),
  INDEX idx_slot (department_id, appointment_date, appointment_time),
  INDEX idx_phone (phone),
  INDEX idx_identifier_checkin (patient_identifier_hash, appointment_date, status)
);

CREATE TABLE appointment_audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  appointment_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(50) NOT NULL,
  old_status VARCHAR(30),
  new_status VARCHAR(30),
  actor VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id),
  INDEX idx_audit_appointment (appointment_id, created_at)
);

CREATE TABLE admin_users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(80) NOT NULL UNIQUE,
  display_name VARCHAR(150) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','clinic','reception') NOT NULL DEFAULT 'reception',
  department_id INT UNSIGNED NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_admin_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
);

CREATE TABLE admin_sessions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  admin_user_id INT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_session_admin FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE CASCADE,
  INDEX idx_session_expiry (expires_at)
);

CREATE TABLE system_audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  admin_user_id INT UNSIGNED NULL,
  actor VARCHAR(80) NOT NULL,
  action VARCHAR(60) NOT NULL,
  target_type VARCHAR(40) NOT NULL,
  target_id VARCHAR(80) NULL,
  details VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_system_audit_admin FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE SET NULL,
  INDEX idx_system_audit_created (created_at),
  INDEX idx_system_audit_actor (actor)
);

CREATE TABLE system_settings (
  setting_key VARCHAR(80) PRIMARY KEY,
  setting_value TEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

INSERT INTO system_settings (setting_key,setting_value) VALUES
('display_youtube_url',''),('booking_enabled','1'),('slot_capacity','10'),('booking_start_time','08:00'),('booking_end_time','12:00'),
('booking_slot_minutes','20'),('booking_days_ahead','10'),('booking_weekdays','[1,2,3,4,5]');
INSERT INTO system_settings (setting_key,setting_value) VALUES
('hospital_name','โรงพยาบาลจัตุรัส'),('hospital_phone','044-851-200'),('booking_closed_message','ขณะนี้ปิดรับคิว'),
('max_patient_bookings','3'),('checkin_enabled','1'),('checkin_early_minutes','60'),('checkin_radius_meters','250'),('display_announcement_repeats','1');

CREATE TABLE kiosk_visit_requests (
  id CHAR(36) PRIMARY KEY,
  patient_id CHAR(36) NOT NULL,
  visit_date DATE NOT NULL,
  reason_encrypted TEXT NOT NULL,
  appointment_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_kiosk_visit_patient_date (patient_id,visit_date),
  CONSTRAINT fk_kiosk_visit_patient FOREIGN KEY (patient_id) REFERENCES kiosk_patients(id),
  CONSTRAINT fk_kiosk_visit_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id)
) ENGINE=InnoDB;

CREATE TABLE display_videos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  source_type ENUM('youtube','local') NOT NULL DEFAULT 'youtube',
  youtube_url VARCHAR(500) NULL UNIQUE,
  media_filename VARCHAR(80) NULL UNIQUE,
  starts_at DATETIME NULL,
  ends_at DATETIME NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_display_video_admin FOREIGN KEY (created_by) REFERENCES admin_users(id) ON DELETE SET NULL,
  INDEX idx_display_video_active (is_active,sort_order,id)
);

CREATE TABLE display_video_departments (
  display_video_id INT UNSIGNED NOT NULL,
  department_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (display_video_id,department_id),
  CONSTRAINT fk_video_department_video FOREIGN KEY (display_video_id) REFERENCES display_videos(id) ON DELETE CASCADE,
  CONSTRAINT fk_video_department_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
  INDEX idx_video_department_department (department_id,display_video_id)
);

INSERT INTO departments (name, code) VALUES
('อายุรกรรม','MED'),('กุมารเวชกรรม','PED'),('ศัลยกรรมกระดูก','ORT'),
('สูติ-นรีเวช','OBG'),('หู คอ จมูก','ENT'),('ทันตกรรม','DEN');
