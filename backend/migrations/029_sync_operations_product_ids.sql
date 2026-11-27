CREATE TRIGGER `sync_operations_product_id_to_summary`
BEFORE INSERT ON `运营主表`
FOR EACH ROW
INSERT INTO `运营汇总表` (`商品ID`)
SELECT NEW.`商品ID` WHERE CHAR_LENGTH(TRIM(NEW.`商品ID`)) > 0
ON DUPLICATE KEY UPDATE `商品ID` = `运营汇总表`.`商品ID`;
