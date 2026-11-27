import { copyFile, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RowDataPacket } from 'mysql2'
import { database } from './db.js'

interface ProductIdRow extends RowDataPacket {
  productId: string
}

interface ImageFile {
  productId: string
  sourcePath: string
  productRoot: string
}

interface ProductImages {
  productId: string
  links: string[]
  files: Array<{ sourcePath: string; destinationPath: string }>
}

const supportedExtensions = new Set(['.avif', '.gif', '.jpeg', '.jpg', '.png', '.webp'])
const publicImageRoot = fileURLToPath(new URL('../../frontend/public/product-images/', import.meta.url))

async function collectImages(directory: string, productId?: string, productRoot?: string): Promise<ImageFile[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const images: ImageFile[] = []

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const fullPath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      const nestedProductId = productId ?? (/^\d+$/.test(entry.name) ? entry.name : undefined)
      const nestedProductRoot = productId
        ? productRoot
        : nestedProductId
          ? fullPath
          : undefined
      images.push(...await collectImages(fullPath, nestedProductId, nestedProductRoot))
      continue
    }

    if (!entry.isFile() || !supportedExtensions.has(path.extname(entry.name).toLowerCase())) continue
    const inferredId = productId ?? path.basename(entry.name, path.extname(entry.name))
    if (!/^\d+$/.test(inferredId)) continue
    images.push({
      productId: inferredId,
      sourcePath: fullPath,
      productRoot: productRoot ?? directory,
    })
  }

  return images
}

function encodePath(relativePath: string) {
  return relativePath.split(path.sep).map(encodeURIComponent).join('/')
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const sourceDirectories = args.filter((argument) => argument !== '--dry-run')
  if (sourceDirectories.length !== 1) {
    throw new Error('Usage: npm run import:taobao-images -- <image-directory> [--dry-run]')
  }

  const sourceRoot = path.resolve(sourceDirectories[0]!)
  const sourceImages = await collectImages(sourceRoot)
  if (sourceImages.length === 0) throw new Error('No product image files found in the source directory.')

  const connection = await database.getConnection()
  try {
    const [rows] = await connection.execute<ProductIdRow[]>('SELECT `商品ID` AS productId FROM `运营表`')
    const productIds = new Set(rows.map((row) => String(row.productId).trim()))
    const grouped = new Map<string, ImageFile[]>()

    for (const image of sourceImages) {
      const group = grouped.get(image.productId) ?? []
      group.push(image)
      grouped.set(image.productId, group)
    }

    const products: ProductImages[] = [...grouped.entries()]
      .filter(([productId]) => productIds.has(productId))
      .sort(([left], [right]) => left.localeCompare(right, 'en', { numeric: true }))
      .map(([productId, images]) => {
        images.sort((left, right) => path.relative(left.productRoot, left.sourcePath)
          .localeCompare(path.relative(right.productRoot, right.sourcePath), 'en', { numeric: true }))

        const files = images.map((image) => {
          const relativePath = path.relative(image.productRoot, image.sourcePath)
          const segments = relativePath.split(path.sep)
          if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
            throw new Error(`Invalid image path for product ${productId}.`)
          }
          const destinationPath = path.join(publicImageRoot, productId, ...segments)
          return { sourcePath: image.sourcePath, destinationPath }
        })

        return {
          productId,
          files,
          links: files.map(({ destinationPath }) => {
            const relativePath = path.relative(publicImageRoot, destinationPath)
            return '/product-images/' + encodePath(relativePath)
          }),
        }
      })

    const unmatchedProductCount = [...grouped.keys()].filter((productId) => !productIds.has(productId)).length
    const productsWithoutImages = productIds.size - products.length
    console.log(`Source images: ${sourceImages.length}`)
    console.log(`Matched products: ${products.length}/${productIds.size}`)
    console.log(`Unmatched image product IDs: ${unmatchedProductCount}`)
    console.log(`Products without source images: ${productsWithoutImages}`)

    if (dryRun) return

    for (let index = 0; index < products.length; index += 100) {
      const batch = products.slice(index, index + 100)
      await Promise.all(batch.flatMap((product) => product.files.map(async (file) => {
        await mkdir(path.dirname(file.destinationPath), { recursive: true })
        await copyFile(file.sourcePath, file.destinationPath)
      })))
    }

    await connection.beginTransaction()
    try {
      for (let index = 0; index < products.length; index += 100) {
        const batch = products.slice(index, index + 100)
        const cases = batch.map(() => 'WHEN ? THEN ?').join(' ')
        const ids = batch.map(() => '?').join(', ')
        const parameters = batch.flatMap((product) => [product.productId, JSON.stringify(product.links)])
        parameters.push(...batch.map((product) => product.productId))
        await connection.execute(
          `UPDATE \`运营表\` SET \`图片\` = CASE \`商品ID\` ${cases} ELSE \`图片\` END WHERE \`商品ID\` IN (${ids})`,
          parameters,
        )
      }
      await connection.commit()
    } catch (error) {
      await connection.rollback()
      throw error
    }

    console.log(`Copied images and updated 运营表.图片 for ${products.length} products.`)
  } finally {
    connection.release()
  }
}

try {
  await main()
} catch (error) {
  console.error('Taobao image import failed:', error instanceof Error ? error.message : 'Unknown error')
  process.exitCode = 1
} finally {
  await database.end()
}
