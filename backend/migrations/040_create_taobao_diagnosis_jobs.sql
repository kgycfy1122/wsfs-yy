CREATE TABLE IF NOT EXISTS taobao_diagnosis_jobs (
  sequence_number BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  id CHAR(36) NOT NULL,
  upload_id CHAR(36) NULL,
  statistics_date DATE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  summary JSON NULL,
  error_message VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (sequence_number),
  UNIQUE KEY uq_diagnosis_job_id (id),
  KEY idx_diagnosis_status (status, sequence_number),
  KEY idx_diagnosis_upload (upload_id, sequence_number),
  KEY idx_diagnosis_version (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
