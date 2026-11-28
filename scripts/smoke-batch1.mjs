/**
 * 第一批 6 项改进的端到端冒烟测试（直连真库 + 测构建产物）。
 *
 * 覆盖：管理员登录失败锁定（含滑动窗口）→ 文章定时发布 → 搜索覆盖正文与标题加权
 *       → 论坛举报（含自举报、重复举报、管理员处理并隐藏内容）。
 *
 * 前置：先跑 `npm run build`，脚本测的是 .vercel/output 里的函数产物，
 *       而不是 apps/api/dist —— 后者相对导入还没补 .js 后缀，Node 解析不了。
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
const { app } = await import(
  pathToFileURL(join(root, '.vercel/output/functions/index.func/app.js')).href
)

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
        if (pair.includes(name)) {
          const dead = pair.slice(name.length).trim() === ''
          const others = cookie.split(';').filter((p) => p.trim() && !p.includes(name))
          cookie = dead ? others.join('; ') : [...others, pair].join('; ')
        }
      }
    }
    const text = await res.text()
    let data
    try {
      data = JSON.parse(text)
    } catch {
      data = text.slice(0, 160)
    }
    return { status: res.status, data }
  }
}

const tag = Date.now().toString(36).slice(-6)
const bcrypt = (await import(pathToFileURL(join(root, 'node_modules/bcryptjs/index.js')).href)).default
const hash = await bcrypt.hash('lock-test-pass-1234', 10)

const adminName = `zz_b1admin_${tag}`
await sql`
  insert into admins (username, password_hash, display_name, role, active, must_change_password)
  values (${adminName}, ${hash}, '批次一测试管理', 'owner', true, false)
`
const memberName = `zz_b1user_${tag}`
const [member] = await sql`
  insert into users (username, email, password_hash, display_name, role, status)
  values (${memberName}, ${memberName + '@example.com'}, ${hash}, '批次一测试会员', 'member', 'active')
  returning id
`
const otherName = `zz_b1other_${tag}`
await sql`
  insert into users (username, email, password_hash, display_name, role, status)
  values (${otherName}, ${otherName + '@example.com'}, ${hash}, '举报测试会员', 'member', 'active')
`
const boardSlug = `zz-b1-board-${tag}`

/* ================================================================== */
console.log('\n=== 1. 管理员登录失败锁定 ===')
/* ================================================================== */
const anon = newClient()
let r = await anon('POST', '/api/auth/login', { username: adminName, password: 'wrong-pass' })
check('第 1 次密码错误 401', r.status === 401, `实际 ${r.status}`)
check('提示剩余次数', String(r.data?.message ?? '').includes('还可尝试 4 次'), String(r.data?.message))

for (let i = 2; i <= 4; i++) {
  r = await anon('POST', '/api/auth/login', { username: adminName, password: 'wrong-pass' })
  check(`第 ${i} 次密码错误 401`, r.status === 401, `实际 ${r.status}`)
}

r = await anon('POST', '/api/auth/login', { username: adminName, password: 'wrong-pass' })
check('第 5 次触发锁定 429', r.status === 429, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 120)}`)
check('错误码 too_many_attempts', r.data?.error === 'too_many_attempts', String(r.data?.error))

const [locked] = await sql`select failed_attempts, locked_until from admins where username = ${adminName}`
check('数据库记录 locked_until', Boolean(locked.locked_until))
check('失败计数达到阈值', locked.failed_attempts === 5, `实际 ${locked.failed_attempts}`)

r = await anon('POST', '/api/auth/login', { username: adminName, password: 'lock-test-pass-1234' })
check('锁定期间正确密码也被拒 429', r.status === 429, `实际 ${r.status}`)

/* 滑动窗口：把上次失败时间推到 20 分钟前，计数 4 应被重置 */
await sql`
  update admins set failed_attempts = 4, locked_until = null,
    last_failed_at = now() - interval '20 minutes'
  where username = ${adminName}
`
r = await anon('POST', '/api/auth/login', { username: adminName, password: 'wrong-pass' })
check('窗口外的旧计数不累计（仍是 401 而非 429）', r.status === 401, `实际 ${r.status}`)
check('并提示剩余 4 次', String(r.data?.message ?? '').includes('还可尝试 4 次'), String(r.data?.message))

await sql`
  update admins set failed_attempts = 0, locked_until = null, last_failed_at = null
  where username = ${adminName}
`
const admin = newClient()
r = await admin('POST', '/api/auth/login', { username: adminName, password: 'lock-test-pass-1234' })
check('解锁后正确密码登录 200', r.status === 200, `实际 ${r.status}`)
const [afterOk] = await sql`select failed_attempts, locked_until from admins where username = ${adminName}`
check('登录成功清零失败计数', afterOk.failed_attempts === 0 && afterOk.locked_until === null)

/* ================================================================== */
console.log('\n=== 2. 文章定时发布 ===')
/* ================================================================== */
const futureIso = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString()
const pastIso = new Date(Date.now() - 3600 * 1000).toISOString()

r = await admin('POST', '/api/admin/articles', {
  title: `定时稿 ${tag}`,
  content: '这篇应该在未来才可见。',
  status: 'published',
  publishedAt: futureIso,
})
check('创建定时稿 201', r.status === 201, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)
const scheduledSlug = r.data?.data?.slug
const scheduledId = r.data?.data?.id

r = await admin('GET', `/api/admin/articles/${scheduledId}`)
check('后台详情标记 scheduled = true', r.data?.data?.scheduled === true, JSON.stringify(r.data?.data?.scheduled))

r = await admin('GET', '/api/admin/articles?search=' + encodeURIComponent(`定时稿 ${tag}`))
check('后台列表能看到定时稿', (r.data?.data?.items ?? []).some((x) => x.id === scheduledId))
check('列表项带 scheduled 标记', (r.data?.data?.items ?? []).find((x) => x.id === scheduledId)?.scheduled === true)

const guest = newClient()
r = await guest('GET', `/api/public/articles/${scheduledSlug}`)
check('前台访问定时稿 404', r.status === 404, `实际 ${r.status}`)

r = await guest('GET', '/api/public/articles?search=' + encodeURIComponent(`定时稿 ${tag}`))
check('前台搜索不到定时稿', !JSON.stringify(r.data).includes(scheduledSlug), `命中 ${r.data?.data?.total}`)

r = await admin('POST', '/api/admin/articles', {
  title: `已发布稿 ${tag}`,
  content: '这篇已经可以看了。',
  status: 'published',
  publishedAt: pastIso,
})
check('创建已发布稿 201', r.status === 201, `实际 ${r.status}`)
const liveSlug = r.data?.data?.slug
const liveId = r.data?.data?.id

r = await admin('GET', `/api/admin/articles/${liveId}`)
check('后台详情 scheduled = false', r.data?.data?.scheduled === false, JSON.stringify(r.data?.data?.scheduled))

r = await guest('GET', `/api/public/articles/${liveSlug}`)
check('前台访问已发布稿 200', r.status === 200, `实际 ${r.status}`)

/* ================================================================== */
console.log('\n=== 3. 搜索覆盖正文 + 标题加权 ===')
/* ================================================================== */
const token = `zztoken${tag}`
// 正文命中：token 放在 120 字之后，保证不在摘要里
const bodyOnly = '铺垫内容，用于把关键词推到摘要范围之外。'.repeat(8) + `这里才出现关键词 ${token}`
r = await admin('POST', '/api/admin/articles', {
  title: `正文命中测试 ${tag}`,
  content: bodyOnly,
  status: 'published',
  publishedAt: pastIso,
})
check('创建正文命中稿 201', r.status === 201, `实际 ${r.status}`)
const bodyHitId = r.data?.data?.id
const bodyHitSlug = r.data?.data?.slug

const [excerptRow] = await sql`select excerpt from articles where id = ${bodyHitId}`
check('摘要里确实不含关键词（排除假通过）', !String(excerptRow.excerpt).includes(token), String(excerptRow.excerpt).slice(0, 80))

// 标题命中：发布时间更早，若不加权就会排在正文命中之后
r = await admin('POST', '/api/admin/articles', {
  title: `关键词 ${token} 在标题里`,
  content: '正文与关键词无关。',
  status: 'published',
  publishedAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(),
})
check('创建标题命中稿 201', r.status === 201, `实际 ${r.status}`)
const titleHitId = r.data?.data?.id
const titleHitSlug = r.data?.data?.slug

r = await guest('GET', '/api/public/articles?search=' + encodeURIComponent(token))
check('搜索能命中正文里的词 200', r.status === 200, `实际 ${r.status}`)
const hits = r.data?.data?.items ?? []
check('结果包含正文命中稿', hits.some((x) => x.slug === bodyHitSlug), `命中 ${hits.length} 条`)
check('结果包含标题命中稿', hits.some((x) => x.slug === titleHitSlug))
check(
  '标题命中排在正文命中之前',
  hits.findIndex((x) => x.slug === titleHitSlug) < hits.findIndex((x) => x.slug === bodyHitSlug),
  `顺序 ${hits.map((x) => x.slug).join(' → ')}`,
)

/* ================================================================== */
console.log('\n=== 4. 论坛举报 ===')
/* ================================================================== */
r = await admin('POST', '/api/admin/forum/boards', {
  name: `举报测试版块${tag}`,
  slug: boardSlug,
  postPolicy: 'member_only',
})
check('创建版块 201', r.status === 201, `实际 ${r.status}`)
const boardId = r.data?.data?.board?.id

const author = newClient()
await author('POST', '/api/account/login', { account: memberName, password: 'lock-test-pass-1234' })
const memberClient = author
r = await author('POST', '/api/forum/topics', {
  boardId,
  title: `待举报主题 ${tag}`,
  content: '这是一条会被举报的内容。',
})
check('作者发主题 201', r.status === 201, `实际 ${r.status}`)
const topicId = r.data?.data?.topic?.id
const topicSlug = r.data?.data?.topic?.slug

r = await author('POST', '/api/forum/reports', { targetType: 'topic', targetId: topicId, reason: 'spam' })
check('举报自己内容 400', r.status === 400, `实际 ${r.status}`)
check('错误码 self_report', r.data?.error === 'self_report', String(r.data?.error))

const reporter = newClient()
await reporter('POST', '/api/account/login', { account: otherName, password: 'lock-test-pass-1234' })
r = await reporter('POST', '/api/forum/reports', {
  targetType: 'topic',
  targetId: topicId,
  reason: 'spam',
  detail: '这是一条测试举报说明',
})
check('举报他人主题 201', r.status === 201, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)
const reportId = r.data?.data?.id

r = await reporter('POST', '/api/forum/reports', { targetType: 'topic', targetId: topicId, reason: 'abuse' })
check('重复举报 409', r.status === 409, `实际 ${r.status}`)
check('错误码 already_reported', r.data?.error === 'already_reported', String(r.data?.error))

r = await guest('POST', '/api/forum/reports', { targetType: 'topic', targetId: topicId, reason: 'spam' })
check('未登录举报 401', r.status === 401, `实际 ${r.status}`)

r = await reporter('POST', '/api/forum/reports', { targetType: 'topic', targetId: 99999999, reason: 'spam' })
check('举报不存在的内容 404', r.status === 404, `实际 ${r.status}`)

r = await reporter('POST', '/api/forum/reports', { targetType: 'topic', targetId: topicId, reason: 'nonsense' })
check('非法理由 400', r.status === 400, `实际 ${r.status}`)

r = await author('GET', '/api/admin/reports')
check('普通会员访问举报管理 403', r.status === 403 || r.status === 401, `实际 ${r.status}`)

r = await admin('GET', '/api/admin/reports?status=pending&pageSize=100')
check('管理员列表 200', r.status === 200, `实际 ${r.status}`)
const list = r.data?.data?.items ?? []
const found = list.find((x) => x.id === reportId)
check('列表包含该举报', Boolean(found))
check('带出被举报内容预览', String(found?.target?.content ?? '').includes('会被举报'), JSON.stringify(found?.target ?? {}).slice(0, 120))
check('带出主题标题', String(found?.target?.topicTitle ?? '').includes(tag))
check('带出举报人', Boolean(found?.reporter?.displayName), JSON.stringify(found?.reporter ?? {}))
check('pendingCount >= 1', (r.data?.data?.pendingCount ?? 0) >= 1, `实际 ${r.data?.data?.pendingCount}`)

r = await admin('POST', `/api/admin/reports/${reportId}/resolve`, { status: 'invalid' })
check('非法处理结果 400', r.status === 400, `实际 ${r.status}`)

r = await admin('POST', `/api/admin/reports/${reportId}/resolve`, {
  status: 'resolved',
  hideTarget: true,
  note: '已隐藏并通知作者',
})
check('处理举报 200', r.status === 200, `实际 ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)

r = await guest('GET', `/api/forum/topics/${topicSlug}`)
check('处理后主题已隐藏（前台 404）', r.status === 404, `实际 ${r.status}`)

const [resolved] = await sql`select status, handled_by, handled_at, detail from forum_reports where id = ${reportId}`
check('举报状态已置 resolved', resolved.status === 'resolved')
check('记录了处理人', resolved.handled_by !== null)
check('记录了处理时间', resolved.handled_at !== null)
check('备注已追加', String(resolved.detail ?? '').includes('[处理备注]'))

const [hiddenTopic] = await sql`select status from forum_topics where id = ${topicId}`
check('主题在库中为 hidden', hiddenTopic.status === 'hidden', String(hiddenTopic.status))

r = await admin('GET', '/api/admin/reports?status=pending&pageSize=100')
check('已处理的不再出现在待处理列表', !(r.data?.data?.items ?? []).some((x) => x.id === reportId))

/* ================================================================== */
console.log('\n=== 清理 ===')
/* ================================================================== */
await sql`delete from forum_reports where reporter_id in (select id from users where username like ${'zz_b1%'})`
await sql`delete from forum_topics where board_id = ${boardId}`
await sql`delete from forum_boards where id = ${boardId}`
await sql`delete from articles where slug like ${'%' + tag + '%'}`
await sql`delete from users where username like ${'zz_b1%'}`
await sql`delete from admins where username like ${'zz_b1%'}`

const [left] = await sql`
  select
    (select count(*)::int from articles where slug like ${'%' + tag + '%'}) as articles,
    (select count(*)::int from users where username like 'zz_b1%') as users,
    (select count(*)::int from admins where username like 'zz_b1%') as admins,
    (select count(*)::int from forum_reports where reporter_id is not null and target_id = ${topicId}) as reports
`
check('测试文章已清理', left.articles === 0, `剩 ${left.articles}`)
check('测试账号已清理', left.users === 0 && left.admins === 0)
check('测试举报已清理', left.reports === 0, `剩 ${left.reports}`)

console.log(`\n${fail === 0 ? '✓' : '✗'} 通过 ${pass}，失败 ${fail}`)
await sql.end()
if (fail > 0) process.exit(1)
