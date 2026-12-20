#!/usr/bin/env node
// 修复 WorkBuddy：重扫本机 WorkBuddy 桌面端登录态 → 把最新票据同步回 dsh 的 vault → 用只读目录接口验证网关是否接受。
// 不打印任何 token / refreshToken，只读 JWT 的 iat/exp 和长度。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const HOME = process.env.USERPROFILE || homedir()
const flags = new Set(process.argv.slice(2))
const CHECK_ONLY = flags.has('--check') || flags.has('-n')
const PLUGIN_DIR = process.env.WORKBUDDY_PLUGIN_DIR || join(HOME, '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-connect-workbuddy')
const PLUGIN_ENTRY = join(PLUGIN_DIR, 'lib', 'index.js')
const VAULT_DIR = join(HOME, '.dsh', 'workbuddy-vault', 'cn')
const AUTH_DIR = join(HOME, '.workbuddy', 'auth')

const fmt = (value) => {
  if (!value) return '—'
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(d)
}

/** 只解出 JWT 的 iat / exp，不输出 payload 里的其它内容。 */
function jwtTimes(token) {
  try {
    const parts = String(token || '').split('.')
    if (parts.length < 2) return {}
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    return {
      ...(typeof payload.iat === 'number' ? { iat: new Date(payload.iat * 1000) } : {}),
      ...(typeof payload.exp === 'number' ? { exp: new Date(payload.exp * 1000) } : {}),
    }
  } catch {
    return {}
  }
}

function readVault() {
  if (!existsSync(VAULT_DIR)) return []
  const rows = []
  for (const file of readdirSync(VAULT_DIR).filter((f) => f.endsWith('.json'))) {
    const full = join(VAULT_DIR, file)
    try {
      const doc = JSON.parse(readFileSync(full, 'utf8'))
      const auth = doc.auth || {}
      const token = String(auth.accessToken || '')
      const times = jwtTimes(token)
      rows.push({
        file, full, doc, tokenLen: token.length,
        accountId: doc.accountId || '',
        domain: auth.domain || '',
        mtime: statSync(full).mtime,
        refreshedAt: typeof doc.refreshedAtMs === 'number' ? new Date(doc.refreshedAtMs) : undefined,
        iat: times.iat, exp: times.exp,
      })
    } catch {
      rows.push({ file, full, doc: null, tokenLen: 0, accountId: '', domain: '', mtime: statSync(full).mtime })
    }
  }
  rows.sort((a, b) => b.mtimeMs - a.mtimeMs || b.mtime.getTime() - a.mtime.getTime())
  return rows
}

function printVault(title, rows) {
  console.log(`\n== ${title} ==`)
  if (rows.length === 0) { console.log('  （vault 为空）'); return }
  for (const r of rows) {
    console.log(`  文件 ${r.file}`)
    console.log(`    账号 ${r.accountId || '—'} · 域 ${r.domain || '—'} · token ${r.tokenLen} 字节`)
    console.log(`    vault 写入 ${fmt(r.mtime)} · refreshedAt ${fmt(r.refreshedAt)}`)
    console.log(`    JWT 签发 ${fmt(r.iat)} · 过期 ${fmt(r.exp)}`)
  }
}

function showLogoutOrigin() {
  const p = join(AUTH_DIR, 'workbuddy-desktop.info.logout-origin.json')
  if (!existsSync(p)) return
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'))
    console.log(`\n桌面端上次退出记录：reason=${j.reason || '—'} · intent=${j.intent || '—'} · trigger=${j.trigger || '—'} · signal=${j.evidence?.signal?.kind || '—'}`)
  } catch {}
}

async function main() {
  console.log('== 免费鸡蛋修复工具 · WorkBuddy 凭据刷新 ==')
  console.log(`插件 ${PLUGIN_DIR}`)
  console.log(`vault ${VAULT_DIR}`)
  if (!existsSync(PLUGIN_ENTRY)) {
    console.error(`✗ 找不到 WorkBuddy 连接器：${PLUGIN_ENTRY}`)
    return 1
  }
  for (const name of ['workbuddy-desktop.info']) {
    try { console.log(`桌面端票据文件 ${name}：写入时间 ${fmt(statSync(join(AUTH_DIR, name)).mtime)}`) } catch { console.log(`桌面端票据文件 ${name}：不存在`) }
  }

  const before = readVault()
  printVault('刷新前 vault', before)
  showLogoutOrigin()

  let accounts = []
  if (!CHECK_ONLY) {
    console.log('\n[1/2] 重扫 WorkBuddy 桌面端登录态并同步 vault …')
    try {
      const mod = await import(pathToFileURL(PLUGIN_ENTRY).href)
      const Store = mod.WorkBuddyCredentialStore
      if (typeof Store !== 'function') throw new Error('插件没有导出 WorkBuddyCredentialStore')
      const store = new Store({ region: 'cn' })
      accounts = await store.readAll()
      console.log(`  发现 ${accounts.length} 个 WorkBuddy 账号`)
      for (const a of accounts) {
        console.log(`  · 账号 ${a.uid || '—'} · 域 ${a.domain || '—'} · 到期 ${fmt(a.expiresAtMs)} · token ${String(a.accessToken || '').length} 字节`)
      }
    } catch (e) {
      console.error(`✗ 重扫失败：${e?.message || e}`)
      return 1
    }
    const afterRows = readVault()
    printVault('刷新后 vault', afterRows)
    const b = before[0], a = afterRows[0]
    if (b && a) {
      const changed = !b.iat || !a.iat || b.iat.getTime() !== a.iat.getTime()
      console.log(changed ? '\n  ✓ vault 已拿到新票据（签发时间已更新）' : '\n  · vault 票据未变化（桌面端当前仍是同一张票，可能原本就有效）')
    }
  } else {
    console.log('\n[--check] 仅检查，不重扫。')
  }

  console.log('\n[2/2] 用只读目录接口验证网关是否接受当前票据 …')
  const rows = readVault()
  const latest = rows.find((r) => r.doc && r.tokenLen > 0)
  const token = accounts[0]?.accessToken || latest?.doc?.auth?.accessToken || ''
  const domain = accounts[0]?.domain || latest?.domain || 'www.workbuddy.cn'
  if (!token) {
    console.error('✗ vault 里没有可用的 WorkBuddy 票据。请打开 WorkBuddy 桌面端确认已登录后，再运行本修复命令。')
    return 1
  }
  const host = String(domain).replace(/^https?:\/\//, '').replace(/\/+$/, '')
  try {
    const res = await fetch(`https://${host}/v2/enterprises/personal/models`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
    let modelCount = 0
    let errText = ''
    try {
      const j = await res.json()
      modelCount = Array.isArray(j?.data?.models) ? j.data.models.length : 0
      if (!res.ok) errText = `code=${j?.code ?? '—'} msg=${String(j?.msg || '').slice(0, 120)}`
    } catch {}
    if (res.ok && modelCount > 0) {
      console.log(`  ✓ HTTP ${res.status} · 网关已接受新票 · 可见 ${modelCount} 个模型`)
      console.log('\n✅ WorkBuddy 修复成功，现在可以继续使用。')
      return 0
    }
    console.error(`  ✗ 网关未通过：HTTP ${res.status}${errText ? ' · ' + errText : ''}`)
    console.error('  票据可能被吊销或桌面端尚未写入新票。请打开 WorkBuddy 桌面端完成一次登录/唤醒后，再运行本修复命令。')
    return 1
  } catch (e) {
    console.error(`  ✗ 验证请求失败：${e?.message || e}`)
    return 1
  }
}

process.exitCode = await main()
