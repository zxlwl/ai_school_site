/**
 * 登录暴力破解防护。
 *
 * 放在数据库而不是进程内存的原因：serverless 每个请求可能落在不同实例，
 * 内存计数既不共享、冷启动后还会归零，等于没有防护。
 *
 * 策略：
 * - 连续失败 5 次 → 锁定 15 分钟
 * - 锁定期间即使密码正确也拒绝（否则攻击者能用「密码对不对」的差异
 *   在锁定期内继续试探，锁定就失去意义）
 * - 登录成功立即清零
 * - 失败计数带滑动过期：超过 15 分钟没再失败就重新计数，避免把
 *   一个月前手滑的 4 次和今天的一次算在一起
 */

export const MAX_FAILED_ATTEMPTS = 5
export const LOCK_MINUTES = 15

/** 失败计数的有效窗口（分钟）。超过这个时间没有新失败，计数自动作废。 */
export const ATTEMPT_WINDOW_MINUTES = 15

export interface LoginGuardState {
  failedAttempts: number
  lockedUntil: Date | null
  /** 上次失败时刻；用于滑动窗口，太久没失败就重新计数 */
  lastFailedAt: Date | null
}

export type LoginCheck =
  /** 可以继续校验密码 */
  | { allowed: true }
  /** 账号被锁定，remainingMinutes 为剩余分钟数（向上取整，至少 1） */
  | { allowed: false; remainingMinutes: number }

/** 判断当前是否处于锁定期。 */
export function checkLock(state: LoginGuardState, now = new Date()): LoginCheck {
  if (!state.lockedUntil) return { allowed: true }
  const remainMs = state.lockedUntil.getTime() - now.getTime()
  if (remainMs <= 0) return { allowed: true }
  return { allowed: false, remainingMinutes: Math.max(1, Math.ceil(remainMs / 60_000)) }
}

/**
 * 记录一次失败。
 *
 * 返回下一次失败时应写回的字段值。
 *
 * 滑动窗口的真正含义：距离上次失败超过 ATTEMPT_WINDOW_MINUTES 就
 * 重新从 1 开始，而不是接着旧计数累加。没有这一步的话，一个人三个月里
 * 手滑 4 次、今天再错 1 次就会被锁 15 分钟，体验莫名其妙。
 */
export function recordFailure(
  state: LoginGuardState,
  now = new Date(),
): { failedAttempts: number; lockedUntil: Date | null; lastFailedAt: Date } {
  const windowMs = ATTEMPT_WINDOW_MINUTES * 60_000
  const stale = !state.lastFailedAt || now.getTime() - state.lastFailedAt.getTime() > windowMs
  const base = stale ? 0 : state.failedAttempts
  const next = base + 1

  if (next >= MAX_FAILED_ATTEMPTS) {
    return {
      failedAttempts: next,
      lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60_000),
      lastFailedAt: now,
    }
  }
  return { failedAttempts: next, lockedUntil: null, lastFailedAt: now }
}

/** 登录成功后清零。 */
export const recordSuccess = {
  failedAttempts: 0,
  lockedUntil: null as Date | null,
  lastFailedAt: null as Date | null,
}
