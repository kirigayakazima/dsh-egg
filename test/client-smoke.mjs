// 客户端注册冒烟：用假 window.__ModuleLoader__ + 最小 React 桩验证 client.js 能注册 settings.section 与输入框额度槽位。
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const code = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8')

let loaded = null
const sandbox = {
  window: { __ModuleLoader__: { load(def) { loaded = def } }, addEventListener() {}, removeEventListener() {}, innerWidth: 1200, innerHeight: 800 },
  console: { warn() {}, log() {}, error() {} },
  setTimeout, clearTimeout, setInterval, clearInterval, AbortController,
  fetch: async () => { throw new Error('not used') },
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector() { return null }, head: { appendChild() {} }, createElement() { return { dataset: {} } }, body: {} },
}
vm.runInNewContext(code, sandbox, { filename: 'client.js' })
if (!loaded || loaded.id !== 'dsh-egg') throw new Error('ModuleLoader.load 未调用或 id 不对')

// 记录 hook 状态的极简 React 桩：useState 读写真实内存槽，便于测 setState 之后的行为。
function makeReact() {
  const states = []
  let cursor = 0
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(init) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init
      return [states[i], (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v }]
    },
    useEffect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') React.__cleanups.push(cleanup) },
    useCallback: (fn) => fn,
    useRef(v) { return { current: v } },
    __states: states, __cleanups: [],
    __reset() { cursor = 0 },
  }
  return React
}

function render(component, props, React) {
  React.__reset()
  let out
  let err = null
  try { out = component(props || {}) } catch (e) { err = e }
  // 让回调里的 setState 生效后再渲染一次
  React.__reset()
  if (!err) { try { out = component(props || {}) } catch (e) { err = e } }
  for (const c of React.__cleanups.splice(0)) { try { c() } catch {} }
  if (err) throw err
  return out
}

function collectText(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return collectText(node.type({ ...(node.props || {}), children: node.children }))
    return (node.children || []).map(collectText).join('')
  }
  return ''
}
function find(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) { for (const n of node) find(n, pred, acc); return acc }
  if (pred(node)) acc.push(node)
  for (const c of node.children || []) find(c, pred, acc)
  return acc
}

const React = makeReact()
const mod = loaded.factory((name) => { if (name === 'react') return React; if (name === 'react-dom') return { createPortal: (el) => el }; throw new Error('unexpected require ' + name) })
if (mod.name !== 'dsh-egg') throw new Error('导出 name 不对')
if (!Array.isArray(mod.inject) || !mod.inject.includes('slots')) throw new Error('inject 应包含 slots')

const registrations = []
const ctx = {
  slots: {
    inject(slotName, fn) { fn() },
    register(meta, component) { registrations.push({ meta, component }); return () => {} },
  },
}
mod.apply(ctx)

const settings = registrations.find((r) => r.meta.name === 'settings.section')
if (!settings || settings.meta.id !== 'dsh-egg' || typeof settings.component !== 'function') throw new Error('settings.section 注册失败')
if (settings.meta.label() !== '免费鸡蛋') throw new Error('label 不对: ' + settings.meta.label())

const composer = registrations.find((r) => r.meta.name === 'conversation.input.right')
if (!composer || composer.meta.id !== 'dsh-egg-composer-quota') throw new Error('conversation.input.right 额度槽位未注册')
if (typeof composer.meta.order !== 'number' || composer.meta.order < 4) throw new Error('额度槽位 order 应晚于 trae/workbuddy 的 4')

// 设置页加载态（status=null）不抛错
const el = render(settings.component, {}, React)
if (!el || el.type !== 'div') throw new Error('设置页加载态渲染异常')

// 输入框读数：其它 provider 选中时不渲染；egg 选中（或宿主没给 useProjection）时渲染读数
const gatedOther = render(composer.component, { useProjection: () => ({ next: { provider: 'trae', model: 'x' } }) }, React)
if (gatedOther !== null) throw new Error('选中 trae 时 egg 读数应返回 null，避免与 Trae 读数重复')

// 门控组件返回的是内部 Badge 元素；真正调用它渲染出 host 元素树
function renderBadge(projection) {
  React.__reset()
  const gate = composer.component(projection === undefined ? {} : { useProjection: projection })
  if (gate === null) return null
  if (typeof gate.type !== 'function') throw new Error('egg 选中时读数未渲染')
  return gate.type(gate.props || {})
}
const gatedEgg = renderBadge(() => ({ next: { provider: 'egg', model: 'auto' } }))
if (!gatedEgg || gatedEgg.type !== 'div') throw new Error('选中 egg 时读数未渲染')
const noProjection = renderBadge(undefined)
if (!noProjection || noProjection.type !== 'div') throw new Error('宿主无 useProjection 时读数也应渲染')
for (const c of React.__cleanups.splice(0)) { try { c() } catch {} }

// 读数按钮：无数据时显示「🥚 额度 …」
const btn = find(gatedEgg, (n) => n.props && n.props.className === 'dsm-egg-quota-trigger')[0]
if (!btn) throw new Error('找不到读数按钮')
const label = collectText(btn)
if (!/🥚/.test(label)) throw new Error('读数按钮文案异常: ' + label)
if (typeof btn.props.onClick !== 'function') throw new Error('读数按钮不可点击')

// 用注入的 fetch 驱动真实数据路径：返回额度文档后重新渲染应能看到每个来源的数字/文案
const sample = {
  ok: true, at: Date.now(), ttlMs: 60000,
  sources: {
    workbuddy: { id: 'workbuddy', ok: true, kind: 'credits', unit: '积分', remaining: 1619.4, total: 2550, summary: '3 个有余额的积分包', parts: [{ name: '拉新权益包', remain: 1419.4, size: 1500 }] },
    qwenwork: { id: 'qwenwork', ok: true, kind: 'credits', unit: '积分', remaining: 465.74, plan: '个人基础版', summary: '个人基础版' },
    trae: { id: 'trae', ok: true, kind: 'credits', unit: '积分', remaining: 1799.8004, total: 1800, summary: '6 个有余额的积分包' },
    minimaxcode: { id: 'minimaxcode', ok: false, error: 'MiniMax HTTP 401', previous: { remaining: 1199.835, at: Date.now() - 120000, stale: true } },
    qoder: { id: 'qoder', ok: true, kind: 'credits', unit: '积分', remaining: 389, total: 400, plan: 'Pro 试用', summary: '套餐 289/300 · 加赠 100/100' },
    scnet: { id: 'scnet', ok: true, kind: 'metered', remaining: null, summary: '按 token 计量 · 上游未提供剩余额度读数' },
  },
}
const asked = []
sandbox.fetch = async (url) => { asked.push(String(url)); return { ok: true, status: 200, json: async () => sample } }
const eggGate = () => ({ useProjection: () => ({ next: { provider: 'egg' } }) })
let live = renderBadge(eggGate())
await new Promise((r) => setTimeout(r, 0)) // 让 effect 里的 request().then 落地
const cleanups = React.__cleanups.splice(0)
live = renderBadge(eggGate())
if (!asked.some((u) => u === '/api/dsh-egg/quota')) throw new Error('读数组件未请求 /api/dsh-egg/quota: ' + JSON.stringify(asked))
const text = collectText(live)
for (const piece of ['🥚 剩余', 'WB 1,619', '千问 465', 'Trae 1,799', 'MM 1,199(旧)', 'Qoder 389', 'SC 按量']) {
  if (!text.includes(piece)) throw new Error('读数缺少「' + piece + '」: ' + text)
}

// 点击展开面板 → 再次渲染应出现 dialog（portal 目标）与刷新按钮
const button2 = find(live, (n) => n.props && n.props.className === 'dsm-egg-quota-trigger')[0]
button2.props.onClick()
React.__reset()
live = eggGate() && (() => { const g = composer.component(eggGate()); return g.type(g.props || {}) })()
const dialog = find(live, (n) => n.props && n.props.className === 'dsm-egg-quota-panel')[0]
if (!dialog) throw new Error('点击读数未展开额度面板')
const panelText = collectText(dialog)
for (const piece of ['各来源剩余额度', '刷新', 'WorkBuddy 国内', '千问办公', 'Trae CN', 'MiniMax Code 国内', 'Qoder 国际', '按量计费', '上次读数', '更新于', '加赠 100/100', '不可跨家相加']) {
  if (!panelText.includes(piece)) throw new Error('面板缺少「' + piece + '」: ' + panelText)
}
if (!find(dialog, (n) => n.props && n.props.className === 'dsm-egg-quota-refresh').length) throw new Error('面板没有刷新按钮')
for (const c of [...cleanups, ...React.__cleanups.splice(0)]) { try { c() } catch {} }

console.log('✓ client.js 装载成功；注册 settings.section(id=dsh-egg) 与 conversation.input.right(id=dsh-egg-composer-quota, order=' + composer.meta.order + ')')
console.log('✓ 输入框读数：' + text + '；面板展开 ' + JSON.stringify(panelText.slice(0, 120)) + '…')
