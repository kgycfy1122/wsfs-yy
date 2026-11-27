ALTER TABLE `推广表`
  ADD COLUMN `上传批次ID` CHAR(36) NULL,
  ADD KEY `idx_promotion_upload` (`上传批次ID`, `记录ID`);
