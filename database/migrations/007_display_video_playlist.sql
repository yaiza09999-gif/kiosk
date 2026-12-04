USE hospital_queue;

CREATE TABLE IF NOT EXISTS display_videos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  youtube_url VARCHAR(500) NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT UNSIGNED NOT NULL DEFAULT 0,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_display_video_admin FOREIGN KEY (created_by) REFERENCES admin_users(id) ON DELETE SET NULL,
  INDEX idx_display_video_active (is_active,sort_order,id)
);

INSERT IGNORE INTO display_videos (title,youtube_url,is_active,sort_order)
SELECT 'วิดีโอความรู้',setting_value,TRUE,1 FROM system_settings
WHERE setting_key='display_youtube_url' AND setting_value IS NOT NULL AND setting_value<>'';
