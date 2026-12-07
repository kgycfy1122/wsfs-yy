ALTER TABLE `商品信息`
  ADD COLUMN `款号` VARCHAR(255) COLLATE utf8mb4_0900_bin NULL AFTER `商品ID`,
  ADD KEY `idx_product_style_number` (`款号`);
