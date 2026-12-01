UPDATE `商品库存表` AS inventory
LEFT JOIN `jushuitan_sync_state` AS source
  ON source.`source_sku` = inventory.`商品编码`
  AND source.`sync_key` LIKE 'product:%'
SET inventory.`修改时间` = CAST(
  JSON_UNQUOTE(JSON_EXTRACT(source.`payload`, '$.modified')) AS DATETIME(3)
);
