const { SitemapStream } = require('sitemap')
const { createWriteStream } = require('fs')
const { mkdir } = require('fs/promises')
const { resolve } = require('path')
const { pipeline } = require('stream/promises')
async function generateSitemap() {
  const SITE_URL = (process.env.ORIGIN || 'http://localhost:5567').replace(/\/$/, '')
  const distDir = resolve(process.env.TYPEWORDS_DIST_DIR || resolve(__dirname, '.output/public'))
  const pages = [
    { url: '/', changefreq: 'daily', priority: 1.0 },
    { url: '/words', changefreq: 'daily', priority: 0.9 },
    { url: '/articles', changefreq: 'daily', priority: 0.9 },
    { url: '/nce', changefreq: 'weekly', priority: 0.7 },
    { url: '/doc', changefreq: 'weekly', priority: 0.3 },
    { url: '/help', changefreq: 'monthly', priority: 0.5 },
    { url: '/about', changefreq: 'monthly', priority: 0.5 },
    { url: '/releases', changefreq: 'weekly', priority: 0.4 },
  ]
  const uniquePages = [...new Map(pages.map(page => [page.url, page])).values()]
  await mkdir(distDir, { recursive: true })
  const sitemap = new SitemapStream({ hostname: SITE_URL })
  const writeStream = createWriteStream(resolve(distDir, 'sitemap.xml'))
  const writeCompleted = pipeline(sitemap, writeStream)
  uniquePages.forEach(page => sitemap.write(page))
  sitemap.end()
  await writeCompleted
  console.log(`sitemap.xml generated at ${distDir}`)
}
generateSitemap().catch(error => {
  console.error('sitemap.xml generation failed', error)
  process.exitCode = 1
})
