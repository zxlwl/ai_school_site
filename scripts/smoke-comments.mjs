/**
 * 文章评论端到端冒烟测试（直连真库 + 测构建产物）。
 *
 * 覆盖：公开列表 → 未登录拦截 → 发评论 → 回复归一化 → 计数 →
 *       删除权限 → 管理端隐藏/恢复/彻底删除 → 管理端搜索 → 统计接口。
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import postgres from 'postgres'

const root = resolve(process.cwd())
try {
  for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i === -1) continue
    const k = t.slice(0, i).trim()
    let v = t.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (!process.env[k]) process.env[k] = v
  }
} catch {
  /* ignore */
}

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false })
const { app } = await import(pathToFileURL(join(root, '.vercel/output/functions/index.func/app.js')).href)

let pass = 0
let fail = 0
function check(label, okk, extra = '') {
  if (okk) {
    pass++
    console.log(`  ✓ ${label}`)
  } else {
    fail++
    console.log(`  ✗ ${label} ${extra}`)
  }
}

function newClient() {
  let cookie = ''
  return async (method, path, body) => {
    const headers = { 'content-type': 'application/json' }
    if (cookie) headers.cookie = cookie
    const res = await app.fetch(
      new Request(`http://local${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const pair = c.split(';')[0]
      for (const name of ['school_session=', 'school_user=']) {
        if (!pair.includes(name)) continue
        if (pair.endsWith(name)) {
          cookie = cookie
            .split(';')
            .filter((p) => !p.includes(name))
            .join(';')
        } else {
          const others = cookie.split(';').filter((p) => p.trim() && !p.includes(name))
          cookie = [...others, pair].join('; ')
        }
      }
    }
    const text = await res.text()
    let data
    try {
      data = JSON.parse(text)
    } catch {
      data = text.slice(0, 120)
    }
    return { status: res.status, data }
  }
}

const tag = Date.now().toString(36).slice(-6)
const bcrypt = (await import(pathToFileURL(join(root, 'node_modules/bcryptjs/index.js')).href)).default
const hash = await bcrypt.hash('comment-pass-1234', 10)

/* 准备：一篇已发布文章 + 两个会员 + 一个 editor 管理员 */
const [category] = await sql`
  insert into categories (name, slug, description, color, sort_order)
  values (${'zz测试分类' + tag}, ${'zz-cat-' + tag}, '评论冒烟用', '#2563eb', 999)
  returning id
`
const articleSlug = `zz-comment-article-${tag}`
const [article] = await sql`
  insert into articles (title, slug, content, excerpt, category_id, status, published_at, views)
  values (
    ${'评论测试文章 ' + tag}, ${articleSlug}, '正文内容', '摘要', ${category.id},
    'published', now() - interval '1 hour', 0
  )
  returning id
`
const [draftArticle] = await sql`
  insert into articles (title, slug, content, status, views)
  values (${'评论草稿 ' + tag}, ${'zz-comment-draft-' + tag}, '草稿正文', 'draft', 0)
  returning id
`

const memberName = `zz_cuser_${tag}`
const [member] = await sql`
  insert into users (username, email, password_hash, display_name, role, status)
  values (${memberName}, ${memberName + '@example.com'}, ${hash}, '评论测试甲', 'member', 'active')
  returning id
`
const otherName = `zz_cother_${tag}`
const [other] = await sql`
  insert into users (username, email, password_hash, display_name, role, status)
  values (${otherName}, ${otherName + '@example.com'}, ${hash}, '评论测试乙', 'member', 'active')
  returning id
`
const adminName = `zz_cadmin_${tag}`
await sql`
  insert into admins (username, password_hash, display_name, role, active, must_change_password)
  values (${adminName}, ${hash}, '评论测试管理', 'editor', true, false)
`

console.log('\n=== 1. 公开列表（空）===')
const guest = newClient()
let r = await guest('GET', `/api/comments?article=${articleSlug}`)
check('空列表 200', r.status === 200, `实际 ${r.status}`)
check('items 为空数组', Array.isArray(r.data?.data?.items) && r.data.data.items.length === 0)

r = await guest('GET', '/api/comments')
check('缺少 article 参数 400', r.status === 400, `实际 ${r.status}`)
r = await guest('GET', '/api/comments?article=zz-not-exist-' + tag)
check('文章不存在时返回空列表而非 404', r.status === 200 && r.data?.data?.total === 0, `实际 ${r.status}`)

console.log('\n=== 2. 未登录不能评论 ===')
r = await guest('POST', '/api/comments', { articleSlug, content: '未登录发言' })
check('未登录评论 401', r.status === 401, `实际 ${r.status}`)

console.log('\n=== 3. 会员发评论 ===')
const user = newClient()
r = await user('POST', '/api/account/login', { account: memberName, password: 'comment-pass-1234' })
check('会员登录 200', r.status === 200, `实际 ${r.status}`)
r = await user('POST', '/api/comments', { articleSlug, content: '第一条评论' })
check('发评论 201', r.status === 201, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)
const commentId = r.data?.data?.comment?.id
check('返回体带 id', typeof commentId === 'number')
check('返回作者是本人', r.data?.data?.comment?.author?.displayName === '评论测试甲')

r = await user('POST', '/api/comments', { articleSlug, content: '   ' })
check('空内容 400', r.status === 400, `实际 ${r.status}`)
r = await user('POST', '/api/comments', { articleSlug, content: 'x'.repeat(2001) })
check('超长内容 400', r.status === 400, `实际 ${r.status}`)
r = await user('POST', '/api/comments', { articleSlug: 'zz-comment-draft-' + tag, content: '给草稿评论' })
check('草稿文章不能评论 404', r.status === 404, `实际 ${r.status}`)

console.log('\n=== 4. 回复与归一化 ===')
const other2 = newClient()
r = await other2('POST', '/api/account/login', { account: otherName, password: 'comment-pass-1234' })
check('第二会员登录 200', r.status === 200, `实际 ${r.status}`)

r = await other2('POST', '/api/comments', { articleSlug, content: '回复第一条', parentId: commentId })
check('回复 201', r.status === 201, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)
const replyId = r.data?.data?.comment?.id
check('回复 parentId 指向顶级', r.data?.data?.comment?.parentId === commentId)
check('回复带 replyToAuthor', r.data?.data?.comment?.replyToAuthor === '评论测试甲')

// 回复的回复：parentId 应被归一化到顶级评论
r = await user('POST', '/api/comments', { articleSlug, content: '回复那条回复', parentId: replyId })
check('回复回复 201', r.status === 201, `实际 ${r.status}`)
check('二次回复归一化到顶级', r.data?.data?.comment?.parentId === commentId, `实际 ${r.data?.data?.comment?.parentId}`)
check('二次回复 replyToAuthor 是乙', r.data?.data?.comment?.replyToAuthor === '评论测试乙')

r = await user('POST', '/api/comments', { articleSlug, content: '父评论不存在', parentId: 99999999 })
check('父评论不存在 400', r.status === 400, `实际 ${r.status}`)

console.log('\n=== 5. 列表结构与计数 ===')
r = await guest('GET', `/api/comments?article=${articleSlug}`)
const list = r.data?.data
check('列表 200', r.status === 200, `实际 ${r.status}`)
check('顶级评论 1 条', list?.items?.length === 1, `实际 ${list?.items?.length}`)
check('回复挂在顶级下 2 条', list?.items?.[0]?.replies?.length === 2, `实际 ${list?.items?.[0]?.replies?.length}`)
check('total 只算顶级', list?.total === 1, `实际 ${list?.total}`)

console.log('\n=== 6. 删除权限 ===')
r = await other2('DELETE', `/api/comments/${commentId}`)
check('删他人评论 403', r.status === 403, `实际 ${r.status}`)
r = await user('DELETE', `/api/comments/${commentId}`)
check('删自己评论 200', r.status === 200, `实际 ${r.status}`)
r = await guest('GET', `/api/comments?article=${articleSlug}`)
check('删后列表为空（子回复一并软删）', r.data?.data?.items?.length === 0, `实际 ${r.data?.data?.items?.length}`)

console.log('\n=== 7. 管理端 ===')
const admin = newClient()
r = await admin('POST', '/api/auth/login', { username: adminName, password: 'comment-pass-1234' })
check('管理员登录 200', r.status === 200, `实际 ${r.status}`)
r = await admin('GET', '/api/admin/comments?pageSize=50')
check('管理端列表 200', r.status === 200, `实际 ${r.status}`)
check('返回 publishedCount', typeof r.data?.data?.publishedCount === 'number')

// 新建一条用于隐藏/恢复测试
r = await user('POST', '/api/comments', { articleSlug, content: '将会被隐藏的评论' })
const hideId = r.data?.data?.comment?.id
check('待隐藏评论已建', typeof hideId === 'number', `实际 ${r.status}`)

r = await admin('PUT', `/api/admin/comments/${hideId}`, { status: 'hidden' })
check('隐藏评论 200', r.status === 200, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)
r = await guest('GET', `/api/comments?article=${articleSlug}`)
check('隐藏后公开列表不可见', r.data?.data?.items?.length === 0, `实际 ${r.data?.data?.items?.length}`)
r = await admin('GET', '/api/admin/comments?status=hidden&pageSize=50')
const hiddenRow = r.data?.data?.items?.find((x) => x.id === hideId)
check('后台能看到隐藏评论的正文', !!hiddenRow && hiddenRow.content === '将会被隐藏的评论')

r = await admin('PUT', `/api/admin/comments/${hideId}`, { status: 'published' })
check('恢复评论 200', r.status === 200, `实际 ${r.status}`)
r = await guest('GET', `/api/comments?article=${articleSlug}`)
check('恢复后公开可见', r.data?.data?.items?.length === 1, `实际 ${r.data?.data?.items?.length}`)

r = await admin('PUT', `/api/admin/comments/${hideId}`, { status: 'bogus' })
check('非法状态 400', r.status === 400, `实际 ${r.status}`)

r = await admin('GET', `/api/admin/comments?search=${encodeURIComponent('将会被隐藏')}`)
check('后台按正文搜索命中', r.data?.data?.items?.some((x) => x.id === hideId))

r = await admin('DELETE', `/api/admin/comments/${hideId}`)
check('彻底删除 200', r.status === 200, `实际 ${r.status}`)
const left = await sql`select count(*)::int as n from article_comments where id = ${hideId}`
check('数据库已无该行', left[0].n === 0)

console.log('\n=== 8. 统计接口 ===')
r = await admin('GET', '/api/admin/stats')
const stats = r.data?.data
check('stats 200', r.status === 200, `实际 ${r.status}`)
check('comments 段存在', typeof stats?.comments?.total === 'number')
check('trend 14 天', Array.isArray(stats?.trend) && stats.trend.length === 14, `实际 ${stats?.trend?.length}`)
check('categoryDistribution 是数组', Array.isArray(stats?.categoryDistribution))
check('topArticles 最多 5 条', Array.isArray(stats?.topArticles) && stats.topArticles.length <= 5)
check('forum.pendingReports 存在', typeof stats?.forum?.pendingReports === 'number')
check('users 段存在', typeof stats?.users?.total === 'number')

console.log('\n=== 9. editor 能管评论、viewer 不能 ===')
const [viewer] = await sql`
  insert into admins (username, password_hash, display_name, role, active, must_change_password)
  values (${'zz_cviewer_' + tag}, ${hash}, '只读管理员', 'viewer', true, false)
  returning id
`
const viewerClient = newClient()
r = await viewerClient('POST', '/api/auth/login', { username: `zz_cviewer_${tag}`, password: 'comment-pass-1234' })
check('viewer 登录 200', r.status === 200, `实际 ${r.status}`)
r = await viewerClient('GET', '/api/admin/comments?pageSize=20')
check('viewer 可以读取评论列表', r.status === 200, `实际 ${r.status}`)

r = await user('POST', '/api/comments', { articleSlug, content: 'viewer 不该能隐藏我' })
const guardId = r.data?.data?.comment?.id
r = await viewerClient('PUT', `/api/admin/comments/${guardId}`, { status: 'hidden' })
check('viewer 隐藏评论 403', r.status === 403, `实际 ${r.status}`)

/* ------------------------------ 清理 ------------------------------ */
console.log('\n=== 清理 ===')
await sql`delete from article_comments where article_id = ${article.id}`
await sql`delete from articles where id in (${article.id}, ${draftArticle.id})`
await sql`delete from categories where id = ${category.id}`
await sql`delete from users where id in (${member.id}, ${other.id})`
await sql`delete from admins where username like ${'zz_cadmin_%'} or username like ${'zz_cviewer_%'}`

const leftComments = await sql`select count(*)::int as n from article_comments where article_id = ${article.id}`
check('测试评论已清理', leftComments[0].n === 0)

console.log(`\n${fail === 0 ? '✓' : '✗'} 通过 ${pass}，失败 ${fail}`)
await sql.end()
if (fail > 0) process.exit(1)
