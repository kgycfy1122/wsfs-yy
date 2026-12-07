UPDATE `库存下单填写`
SET `手工日期`=DATE(updated_at), `数据版本`=0, updated_at=updated_at
WHERE `手工日期` IS NULL AND `数据版本` IS NULL AND `填写版本`=0 AND `整款下单数` IS NOT NULL;
