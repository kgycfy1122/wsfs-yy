CREATE TABLE IF NOT EXISTS upload_import_changes (
  change_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  import_id CHAR(36) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  record_key VARCHAR(128) NOT NULL,
  before_state JSON NULL,
  after_state JSON NOT NULL,
  PRIMARY KEY (change_id),
  UNIQUE KEY uq_upload_record (import_id, kind, record_key),
  KEY idx_upload_record_usage (kind, record_key, change_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
