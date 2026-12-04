USE hospital_queue;

ALTER TABLE display_videos
  ADD COLUMN starts_at DATETIME NULL AFTER media_filename,
  ADD COLUMN ends_at DATETIME NULL AFTER starts_at;

CREATE TABLE display_video_departments (
  display_video_id INT UNSIGNED NOT NULL,
  department_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (display_video_id,department_id),
  CONSTRAINT fk_video_department_video FOREIGN KEY (display_video_id) REFERENCES display_videos(id) ON DELETE CASCADE,
  CONSTRAINT fk_video_department_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
  INDEX idx_video_department_department (department_id,display_video_id)
);
