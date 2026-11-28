/**
 * 全站布局：页头 + 页脚。
 *
 * 导航结构（首页 / 文章分类 / 单页 / 公告）全部由后端驱动，
 * 管理员新建一个分类或单页，导航栏会自动出现对应入口。
 */

import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { GraduationCap, LogIn, Mail, MapPin, Menu, Phone, Search, UserRound, X } from 'lucide-react'
import type { Category, Page, SiteSettings, UserProfile } from '@school/shared'
import { useAsync, useSiteSettings } from '../lib/hooks'
import { accountApi, publicApi } from '../lib/api'
import { cn, ToastHost } from './ui'

interface NavData {
  categories: Category[]
  pages: Array<Pick<Page, 'id' | 'title' | 'slug' | 'sortOrder'>>
  siteName: string
}

/**
 * 校徽。faviconUrl 优先，否则用 logoText 缩写做色块。
 *
 * logoText 常是「赣创院」这类 2~4 字缩写。三个汉字挤在一行的小方块里
 * 字号只能压到 9~10px，糊成一团认不出字，所以按字数折行：
 * 1 字一行、2 字一行、3 字折成「上二下一」、4 字折成「上二下二」。
 * 折行后每行字号能到 11~13px，明显更清楚。
 */
function SiteLogo({
  settings,
  size,
  className,
}: {
  settings: SiteSettings
  size: number
  className?: string
}) {
  const iconSize = Math.round(size * 0.56)

  if (settings.faviconUrl) {
    return (
      <img
        src={settings.faviconUrl}
        alt=""
        className={cn('rounded object-contain', className)}
        style={{ width: size, height: size }}
      />
    )
  }

  const text = settings.logoText ?? ''
  const rows =
    text.length <= 2
      ? text
        ? [text]
        : []
      : text.length === 3
        ? [text.slice(0, 2), text.slice(2)]
        : [text.slice(0, 2), text.slice(2, 4)]
  const rowFontSize = text.length <= 1 ? size * 0.5 : text.length === 2 ? size * 0.4 : size * 0.36

  return (
    <span
      className={cn('flex items-center justify-center overflow-hidden rounded-theme', className)}
      style={{ width: size, height: size, backgroundColor: 'var(--c-primary)', color: 'var(--c-primary-fg)' }}
    >
      {rows.length === 0 ? (
        <GraduationCap size={iconSize} />
      ) : (
        <span className="flex flex-col items-center leading-none tracking-tight">
          {rows.map((row, index) => (
            <span key={index} style={{ fontSize: rowFontSize }} className="whitespace-nowrap font-semibold">
              {row}
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

export function SiteLayout() {
  const { data: settings, loading } = useSiteSettings()
  const location = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const [user, setUser] = useState<UserProfile | null>(null)

  const { data: nav } = useAsync<NavData>(() => publicApi.navigation(), [])

  /*
   * 会员会话单独拉取，失败不影响整站渲染 —— 未登录/接口异常时
   * 只是不显示右上角头像，绝不能因此让整个页面出不来。
   */
  useEffect(() => {
    let cancelled = false
    accountApi
      .session()
      .then((session) => {
        if (!cancelled) setUser(session?.authenticated ? (session.user ?? null) : null)
      })
      .catch(() => {
        if (!cancelled) setUser(null)
      })
    return () => {
      cancelled = true
    }
  }, [location.pathname])

  // 路由变化时收起移动端菜单并回到顶部
  useEffect(() => {
    setMenuOpen(false)
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [location.pathname, location.search])

  // 滚动时给页头加阴影，让页面层级更清晰
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  if (loading && !settings) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <GraduationCap className="animate-pulse text-primary" size={40} />
          <p className="text-sm text-muted">正在加载…</p>
        </div>
      </div>
    )
  }

  if (!settings) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center">
        <GraduationCap className="text-muted" size={40} />
        <h1 className="text-lg font-semibold">无法加载站点</h1>
        <p className="max-w-md text-sm text-muted">
          前端已启动，但没能连接到后端 API。请确认 API 服务正在运行，
          并且 <code className="rounded bg-black/5 px-1.5 py-0.5">VITE_API_BASE</code> 指向了正确的地址。
        </p>
        <Link to="/admin" className="btn-primary mt-2">
          进入后台
        </Link>
      </div>
    )
  }

  const categories = nav?.categories ?? []
  const pages = nav?.pages ?? []
  const base = location.pathname.startsWith('/admin') ? '/admin' : '/'

  return (
    <div className="flex min-h-screen flex-col">
      <header
        className={cn(
          'sticky top-0 z-40 border-b bg-surface/85 backdrop-blur-md transition-shadow',
          scrolled ? 'border-border shadow-sm' : 'border-transparent',
        )}
      >
        <div className="container-theme flex h-16 items-center gap-2 sm:gap-4">
          {/* 校徽 + 校名 */}
          <Link
            to="/"
            className="flex min-w-0 shrink items-center gap-2 sm:gap-2.5 lg:max-w-[22rem]"
            aria-label={`${settings.siteName} 首页`}
          >
            <SiteLogo settings={settings} size={32} className="shrink-0 sm:hidden" />
            <SiteLogo settings={settings} size={36} className="hidden shrink-0 sm:flex" />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-sm font-semibold tracking-tight sm:text-[15px]">{settings.siteName}</span>
              {settings.siteTagline && (
                <span className="hidden truncate text-[11px] text-muted sm:block">{settings.siteTagline}</span>
              )}
            </span>
          </Link>

          {/* 桌面端导航 */}
          {/*
            导航项数量必须随宽度收敛：校名可能很长（如「江西师范大学附属中学赣江
            创新研究院分校」），在 1280px 附近如果仍显示全部分类与单页，
            导航会与右侧按钮组重叠。基础 4 项常驻，分类/单页留到 xl 再出现。
          */}
          <nav className="ml-auto hidden min-w-0 items-center gap-0.5 overflow-hidden lg:flex" aria-label="主导航">
            <NavItem to="/" exact>
              首页
            </NavItem>
            <NavItem to="/articles">全部文章</NavItem>
            <NavItem to="/announcements">通知公告</NavItem>
            <NavItem to="/forum">校园论坛</NavItem>
            <span className="hidden items-center gap-0.5 2xl:flex">
              {categories.slice(0, 3).map((category) => (
                <NavItem key={category.id} to={`/category/${category.slug}`}>
                  {category.name}
                </NavItem>
              ))}
              {pages.slice(0, 2).map((page) => (
                <NavItem key={page.id} to={`/${page.slug}`}>
                  {page.title}
                </NavItem>
              ))}
            </span>
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2 lg:ml-0">
            {/*
              手机顶栏塞不下「登录 + 管理后台 + 汉堡」，所以：
              - 搜索：图标按钮，两个断点都在（手机上搜索是高频入口）
              - 账号：手机上只显示头像圆点，文字省掉
              - 管理后台：只在 sm 以上显示，手机上进抽屉
            */}
            <Link
              to="/search"
              className="btn-ghost !px-2 !py-1.5"
              aria-label="搜索"
              title="搜索"
            >
              <Search size={17} aria-hidden />
            </Link>

            {user ? (
              <Link
                to="/account"
                className="btn-ghost !px-1.5 !py-1.5 text-sm sm:!px-2"
                title={`${user.displayName} 的账号中心`}
                aria-label="账号中心"
              >
                {user.avatar ? (
                  <img src={user.avatar} alt="" className="h-6 w-6 rounded-full object-cover" />
                ) : (
                  <span
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold"
                    style={{ backgroundColor: 'var(--c-primary)', color: 'var(--c-primary-fg)' }}
                    aria-hidden
                  >
                    {user.displayName.slice(0, 1)}
                  </span>
                )}
                <span className="hidden max-w-24 truncate sm:inline">{user.displayName}</span>
              </Link>
            ) : (
              <Link
                to="/login"
                className="btn-ghost !px-2 !py-1.5 text-sm sm:!px-3"
                aria-label="登录"
              >
                <LogIn size={15} aria-hidden />
                <span className="hidden sm:inline">登录</span>
              </Link>
            )}

            <Link to="/admin" className="btn-ghost hidden !px-3 !py-1.5 text-sm sm:inline-flex">
              管理后台
            </Link>
            <button
              type="button"
              className="btn-ghost !px-2 !py-1.5 lg:hidden"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-label={menuOpen ? '关闭菜单' : '打开菜单'}
            >
              {menuOpen ? <X size={19} /> : <Menu size={19} />}
            </button>
          </div>
        </div>

        {/* 移动端导航抽屉 */}
        {menuOpen && (
          <nav
            className="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-border lg:hidden animate-fade-in"
            aria-label="移动端导航"
          >
            <div className="container-theme grid gap-0.5 py-3">
              <MobileNavItem to="/" exact>
                首页
              </MobileNavItem>
              <MobileNavItem to="/articles">全部文章</MobileNavItem>
              <MobileNavItem to="/announcements">通知公告</MobileNavItem>
              <MobileNavItem to="/forum">校园论坛</MobileNavItem>
              <MobileNavItem to="/search">
                <span className="inline-flex items-center gap-1.5">
                  <Search size={14} aria-hidden />
                  搜索
                </span>
              </MobileNavItem>
              {categories.length > 0 && (
                <p className="mt-2 px-3 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">文章分类</p>
              )}
              {categories.map((category) => (
                <MobileNavItem key={category.id} to={`/category/${category.slug}`}>
                  {category.name}
                </MobileNavItem>
              ))}
              {pages.length > 0 && (
                <p className="mt-2 px-3 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">更多</p>
              )}
              {pages.map((page) => (
                <MobileNavItem key={page.id} to={`/${page.slug}`}>
                  {page.title}
                </MobileNavItem>
              ))}
              <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3">
                {user ? (
                  <Link to="/account" className="btn-ghost justify-center text-sm">
                    <UserRound size={15} aria-hidden />
                    账号中心
                  </Link>
                ) : (
                  <Link to="/login" className="btn-ghost justify-center text-sm">
                    <LogIn size={15} aria-hidden />
                    登录 / 注册
                  </Link>
                )}
                <Link to="/admin" className="btn-primary justify-center text-sm">
                  管理后台
                </Link>
              </div>
            </div>
          </nav>
        )}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <SiteFooter settings={settings} categories={categories} pages={pages} />
      <ToastHost />
      {/* base 变量保留：后台布局共用同一份页脚样式时可用 */}
      <span className="hidden" aria-hidden data-base={base} />
    </div>
  )
}

function NavItem({ to, exact, children }: { to: string; exact?: boolean; children: React.ReactNode }) {
  return (
    <NavLink
      to={to}
      end={exact}
      className={({ isActive }) =>
        cn(
          'shrink-0 whitespace-nowrap rounded-theme px-2.5 py-1.5 text-[13px] font-medium transition-colors',
          isActive ? 'text-primary' : 'text-fg/75 hover:bg-[color-mix(in_srgb,var(--c-muted)_10%,transparent)] hover:text-fg',
        )
      }
    >
      {children}
    </NavLink>
  )
}

function MobileNavItem({ to, exact, children }: { to: string; exact?: boolean; children: React.ReactNode }) {
  return (
    <NavLink
      to={to}
      end={exact}
      className={({ isActive }) =>
        cn(
          'rounded-theme px-3 py-2.5 text-sm font-medium transition-colors',
          isActive ? 'bg-primary/10 text-primary' : 'hover:bg-[color-mix(in_srgb,var(--c-muted)_10%,transparent)]',
        )
      }
    >
      {children}
    </NavLink>
  )
}

function SiteFooter({
  settings,
  categories,
  pages,
}: {
  settings: SiteSettings
  categories: Category[]
  pages: Array<Pick<Page, 'id' | 'title' | 'slug'>>
}) {
  const year = new Date().getFullYear()

  return (
    <footer className="mt-14 border-t border-border bg-surface sm:mt-20">
      <div className="container-theme grid gap-7 py-9 sm:gap-10 sm:py-12 md:grid-cols-2 lg:grid-cols-4">
        {/* 学校简介 */}
        <div className="lg:col-span-2">
          <div className="flex items-center gap-2.5">
            <SiteLogo settings={settings} size={36} className="shrink-0" />
            <span className="font-semibold">{settings.siteName}</span>
          </div>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-muted">{settings.siteDescription}</p>

          {settings.socialLinks.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-2">
              {settings.socialLinks.map((link) => (
                <a
                  key={`${link.label}-${link.url}`}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="badge-theme border border-border text-muted transition-colors hover:border-primary hover:text-primary"
                >
                  {link.label}
                </a>
              ))}
            </div>
          )}
        </div>

        {/* 快速导航 */}
        <div>
          <h2 className="text-sm font-semibold">快速导航</h2>
          <ul className="mt-4 space-y-2.5 text-sm">
            <li>
              <Link to="/articles" className="text-muted transition-colors hover:text-primary">
                全部文章
              </Link>
            </li>
            <li>
              <Link to="/announcements" className="text-muted transition-colors hover:text-primary">
                通知公告
              </Link>
            </li>
            {categories.slice(0, 4).map((category) => (
              <li key={category.id}>
                <Link to={`/category/${category.slug}`} className="text-muted transition-colors hover:text-primary">
                  {category.name}
                </Link>
              </li>
            ))}
            {pages.slice(0, 3).map((page) => (
              <li key={page.id}>
                <Link to={`/${page.slug}`} className="text-muted transition-colors hover:text-primary">
                  {page.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        {/* 联系方式 */}
        <div>
          <h2 className="text-sm font-semibold">联系我们</h2>
          <ul className="mt-4 space-y-3 text-sm text-muted">
            {settings.contactAddress && (
              <li className="flex gap-2.5">
                <MapPin size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden />
                <span>{settings.contactAddress}</span>
              </li>
            )}
            {settings.contactPhone && (
              <li className="flex gap-2.5">
                <Phone size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden />
                <a href={`tel:${settings.contactPhone}`} className="transition-colors hover:text-primary">
                  {settings.contactPhone}
                </a>
              </li>
            )}
            {settings.contactEmail && (
              <li className="flex gap-2.5">
                <Mail size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden />
                <a href={`mailto:${settings.contactEmail}`} className="transition-colors hover:text-primary">
                  {settings.contactEmail}
                </a>
              </li>
            )}
          </ul>
        </div>
      </div>

      <div className="border-t border-border">
        <div className="container-theme flex flex-col items-center justify-between gap-2 py-5 text-xs text-muted sm:flex-row">
          <p>{settings.footerText || `© ${year} ${settings.siteName}. 保留所有权利.`}</p>
          {settings.icpBeian && <p>{settings.icpBeian}</p>}
        </div>
      </div>
    </footer>
  )
}
