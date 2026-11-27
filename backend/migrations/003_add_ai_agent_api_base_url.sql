ALTER TABLE ai_agents
  ADD COLUMN api_base_url VARCHAR(512) NOT NULL DEFAULT '' AFTER provider;
