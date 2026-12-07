ALTER TABLE `商品库存`
  DROP COLUMN `广州叛逆家服饰有限公司退件报废仓`,
  DROP COLUMN `返修待质检`,
  DROP COLUMN `样衣管理`,
  DROP COLUMN `错版仓`,
  DROP COLUMN `仓库生产版衣仓`,
  ALGORITHM=COPY;
