CREATE TABLE IF NOT EXISTS taobao_diagnosis_results (
  job_id CHAR(36) NOT NULL,
  product_id VARCHAR(128) NOT NULL,
  channel VARCHAR(16) NOT NULL,
  state JSON NOT NULL,
  PRIMARY KEY (job_id, product_id, channel),
  CONSTRAINT fk_diagnosis_result_job FOREIGN KEY (job_id) REFERENCES taobao_diagnosis_jobs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
