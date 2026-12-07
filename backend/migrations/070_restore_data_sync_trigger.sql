CREATE TRIGGER `sync_operations_product_id_to_summary`
BEFORE INSERT ON `参谋数据`
FOR EACH ROW
INSERT INTO `诊断数据` (`商品ID`)
SELECT NEW.`商品ID` WHERE CHAR_LENGTH(TRIM(NEW.`商品ID`)) > 0
ON DUPLICATE KEY UPDATE `商品ID` = `诊断数据`.`商品ID`;
