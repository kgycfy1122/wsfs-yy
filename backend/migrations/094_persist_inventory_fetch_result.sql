ALTER TABLE `商品库存获取设置`
  ADD COLUMN `last_imported_rows` INT UNSIGNED NULL AFTER `last_success_at`,
  ADD COLUMN `last_uploaded_rows` INT UNSIGNED NULL AFTER `last_imported_rows`,
  ADD COLUMN `last_updated_rows` INT UNSIGNED NULL AFTER `last_uploaded_rows`,
  ADD COLUMN `last_duplicate_rows` INT UNSIGNED NULL AFTER `last_updated_rows`;
