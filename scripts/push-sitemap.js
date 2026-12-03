const bookList = require('../../../public/list/article.json')
const dictList = require('../../../public/list/word.json')
async function pushUrls() {
  const site = process.env.ORIGIN || 'http://localhost:5567'
  const token = process.env.BAIDU_PUSH_TOKEN || ''
  const urls = bookList
    .flat()
    .map(book => `${site}/practice-articles/${book.id}`)
    .concat(dictList.flat().map(book => `${site}/practice-words/${book.id}`))
    .concat([`${site}/words`, `${site}/articles`, `${site}/setting`])
    .slice(7, 17)
  if (urls.length === 0) {
    console.error('No URL to push')
    return
  }
  const api = `http://data.zz.baidu.com/urls?site=${site}&token=${token}`
  const body = urls.join('\n')
  try {
    const res = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body,
    })
    const data = await res.json()
    console.log('Baidu push result:', data)
  } catch (err) {
    console.error('Push failed:', err)
  }
}
pushUrls()
