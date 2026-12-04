USE hospital_queue;

ALTER TABLE display_videos
  ADD COLUMN source_type ENUM('youtube','local') NOT NULL DEFAULT 'youtube' AFTER title,
  MODIFY youtube_url VARCHAR(500) NULL,
  ADD COLUMN media_filename VARCHAR(80) NULL UNIQUE AFTER youtube_url;
