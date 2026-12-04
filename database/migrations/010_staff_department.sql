-- ผูกบัญชีห้องตรวจกับแผนก เพื่อจำกัดการดูและเรียกคิว
ALTER TABLE admin_users
  ADD COLUMN department_id INT UNSIGNED NULL AFTER role,
  ADD CONSTRAINT fk_admin_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
  ADD INDEX idx_admin_department (department_id);
