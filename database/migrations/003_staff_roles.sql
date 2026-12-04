USE hospital_queue;

ALTER TABLE admin_users
  ADD COLUMN role ENUM('admin','clinic','reception') NOT NULL DEFAULT 'reception' AFTER password_hash;

UPDATE admin_users SET role='admin' WHERE username='admin';
