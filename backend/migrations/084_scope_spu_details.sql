RENAME TABLE `商品信息` TO `SPU明细`;
ALTER TABLE `SPU明细`
  DROP PRIMARY KEY,
  DROP INDEX `uq_product_information_id`,
  DROP INDEX `idx_product_style_number`,
  DROP COLUMN `记录ID`,
  DROP COLUMN `商品ID`,
  DROP COLUMN `淘宝类目`,
  DROP COLUMN `一口价`,
  DROP COLUMN `主图`,
  MODIFY COLUMN `款号` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL FIRST,
  ADD PRIMARY KEY (`款号`);
