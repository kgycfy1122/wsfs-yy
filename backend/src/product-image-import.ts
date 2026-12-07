// Preserve the internal upload-module API while the supported data is now SPU-only.
export { spuDetailHeaders as productImageHeaders, spuDetailColumns as productImageColumns, parseSpuDetailsFile as parseProductImageFile, importSpuDetails as importProductImages } from './spu-details-import.js'
export type { SpuDetailRow as ProductImageRow, ParsedSpuDetails as ParsedProductImages } from './spu-details-import.js'
