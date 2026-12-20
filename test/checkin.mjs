// test/checkin.mjs — 独立只读签到模块离线测试（不碰网络、不碰真实凭据）
import assert from 'node:assert/strict'
import { beijingDayKey, parseTraeCheckinStatus, parseMiniMaxSigninPanel, CheckinService } from '../lib/checkin.js'
import { resolveNativeAlias } from '../lib/router.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'

// 1. Trae 1214 别名已修正为真实可用的 deepseek-v4.1-flash
assert.equal(resolveNativeAlias('trae', 'DeepSeek-V4.1-Flash-1214'), 'deepseek-v4.1-flash-1214')
assert.equal(resolveNativeAlias('trae', 'deepseek-v4.1-flash-1214'), 'deepseek-v4.1-flash-1214')
assert.equal(resolveNativeAlias('trae', 'DeepSeek-V4.1-Flash'), 'deepseek-v4.1-flash')

// 2. 北京时间日期键
assert.match(beijingDayKey(Date.UTC(2026, 11, 20, 0, 0, 0)), /^2026-12-20$/)
assert.match(beijingDayKey(Date.UTC(2026, 11, 19, 17, 0, 0)), /^2026-12-20$/)

// 3. Trae 签到状态解析
assert.deepEqual(parseTraeCheckinStatus({ code: 0, data: { checked_in: true, credits: 50, extra_credits: 10 } }), {
  checkedIn: true,
  credits: 60,
})
assert.deepEqual(parseTraeCheckinStatus({ code: 0, data: { checked_in: false, credits: 30 } }), {
  checkedIn: false,
  credits: 30,
})
assert.throws(() => parseTraeCheckinStatus({ code: 4001, message: 'bad' }), /4001/)

// 4. MiniMax 签到面板解析
const panel = parseMiniMaxSigninPanel({
  days: [
    { day_no: 2, points: 400, bonus_points: 0, status: 3, is_today: true },
    { day_no: 1, points: 400, bonus_points: 0, status: 3, is_today: false },
    { day_no: 3, points: 400, bonus_points: 100, status: 1, is_today: false },
  ],
})
assert.equal(panel.today.dayNo, 2)
assert.equal(panel.today.status, 3)
assert.equal(panel.claimable, false)

// 5. CheckinService 隔离与持久化（用不存在的凭据目录 + 临时状态文件）
const stateFile = join(tmpdir(), `dsh-egg-checkin-test-${process.pid}.json`)
const prevHome = process.env.DSH_HOME
process.env.DSH_HOME = join(tmpdir(), `dsh-egg-no-creds-${process.pid}`)
try {
  const svc = new CheckinService({ statePath: stateFile, logger: { warn() {} } })
  const out = await svc.run()
  assert.equal(out.ok, true)
  assert.equal(out.results.length, 3)
  const wb = out.results.find((r) => r.source === 'workbuddy')
  assert.equal(wb.state, 'delegated')
  const trae = out.results.find((r) => r.source === 'trae')
  assert.equal(trae.ok, false)
  assert.equal(trae.state, 'failed')
  const saved = await svc.lastState()
  assert.equal(saved.day, out.day)
  assert.equal(saved.results.length, 3)
} finally {
  if (prevHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = prevHome
  await rm(stateFile, { force: true }).catch(() => {})
}

console.log('checkin tests ok')
