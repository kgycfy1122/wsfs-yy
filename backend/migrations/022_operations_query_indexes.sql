ALTER TABLE `运营主表`
  ADD INDEX `idx_operations_date_product` (`统计日期`, `商品ID`),
  ADD INDEX `idx_operations_product_totals` (`商品ID`, `统计日期`, `支付金额`, `支付件数`, `更新时间`);
