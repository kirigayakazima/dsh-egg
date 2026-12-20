/* global window, fetch, setTimeout, clearTimeout */
// dsh-egg 设置页客户端（经典脚本，由 DSH 的 window.__ModuleLoader__ 装载）。
// 界面只通过 /api/dsh-egg/* 调本插件宿主路由；页面不接触任何密钥。
(function () {
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return

  window.__ModuleLoader__.load({
    id: 'dsh-egg',
    factory: function (require) {
      var module = { exports: {} }
      var React = require('react')
      var h = React.createElement
      var useState = React.useState
      var useEffect = React.useEffect
      var useCallback = React.useCallback
      var useRef = React.useRef
      var ReactDOM = null
      try { ReactDOM = require('react-dom') } catch (e) { ReactDOM = null }

      var API = '/api/dsh-egg'
      var REQUEST_TIMEOUT_MS = 120000

      async function request(path, method, body) {
        var controller = new AbortController()
        var timer = setTimeout(function () { controller.abort() }, REQUEST_TIMEOUT_MS)
        try {
          var res = await fetch(API + path, {
            method: method || 'GET',
            headers: body === undefined ? undefined : { 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: controller.signal,
            credentials: 'same-origin',
          })
          var raw = await res.json().catch(function () { return {} })
          if (!res.ok) throw new Error(raw && raw.error ? raw.error : 'HTTP ' + res.status)
          return raw
        } finally {
          clearTimeout(timer)
        }
      }

      var CSS = {
        page: { display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 2px 28px', fontSize: 13, lineHeight: 1.55, color: 'var(--dsw-alias-label-primary, inherit)' },
        hero: { borderRadius: 14, padding: '16px 18px', background: 'linear-gradient(135deg, rgba(255,176,32,0.16), rgba(255,214,102,0.06))', border: '1px solid rgba(255,176,32,0.28)' },
        title: { margin: 0, fontSize: 18, fontWeight: 650, display: 'flex', alignItems: 'center', gap: 8 },
        sub: { margin: '6px 0 0', opacity: 0.78, fontSize: 12.5 },
        card: { borderRadius: 12, padding: '12px 14px', border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,0.24))', background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.05))' },
        cardTitle: { margin: '0 0 8px', fontSize: 13.5, fontWeight: 650, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
        muted: { opacity: 0.62, fontSize: 12 },
        row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
        btn: { padding: '4px 11px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,0.32))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' },
        btnPrimary: { padding: '4px 11px', borderRadius: 8, border: '1px solid rgba(230,150,0,0.6)', background: 'rgba(255,176,32,0.18)', color: 'inherit', fontSize: 12.5, cursor: 'pointer', fontWeight: 600 },
        btnDanger: { padding: '4px 11px', borderRadius: 8, border: '1px solid rgba(220,80,80,0.5)', background: 'rgba(220,80,80,0.10)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' },
        chip: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px', borderRadius: 999, fontSize: 11.5, border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,0.3))' },
        ok: { background: 'rgba(46,160,67,0.16)', borderColor: 'rgba(46,160,67,0.5)' },
        warn: { background: 'rgba(255,176,32,0.16)', borderColor: 'rgba(255,176,32,0.55)' },
        bad: { background: 'rgba(220,80,80,0.14)', borderColor: 'rgba(220,80,80,0.5)' },
        select: { padding: '3px 8px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,0.32))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', fontSize: 12.5 },
        input: { width: 64, padding: '3px 7px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,0.32))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', fontSize: 12.5 },
        code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11.5, opacity: 0.85 },
        textarea: { width: '100%', minHeight: 56, boxSizing: 'border-box', borderRadius: 8, padding: '6px 8px', border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,0.32))', background: 'var(--dsw-alias-bg-primary, transparent)', color: 'inherit', fontSize: 12.5, fontFamily: 'inherit' },
      }

      var COST_LABEL = { credits: '积分', subscription: '订阅', gift: '赠送额度', free: '免费', paid: '计费', local: '本机' }
      var KIND_LABEL = { native: '原生适配器', 'dsh-model': 'dsh-model 引擎' }
      var MODE_LABEL = { smart: '智能（优先级 + 权重）', priority: '严格优先级', weighted: '加权随机', 'round-robin': '轮询' }
      var QUOTA_ORDER = ['workbuddy', 'workbuddy-global', 'qwenwork', 'trae', 'minimaxcode', 'qoder', 'scnet']
      var QUOTA_SHORT = { workbuddy: 'WB', 'workbuddy-global': 'WBG', qwenwork: '千问', trae: 'Trae', minimaxcode: 'MM', qoder: 'Qoder', scnet: 'SC' }
      var QUOTA_POLL_MS = 900000 // 15 分钟自动轮询一次（页面可见时），想看最新可手点「刷新」

      function ago(ts) {
        if (!ts) return '—'
        var s = Math.max(0, Math.round((Date.now() - ts) / 1000))
        if (s < 60) return s + ' 秒前'
        if (s < 3600) return Math.round(s / 60) + ' 分钟前'
        return Math.round(s / 3600) + ' 小时前'
      }

      function fmtNum(v) {
        if (typeof v !== 'number' || !isFinite(v)) return '—'
        var r = Math.round(v * 100) / 100
        try { return r.toLocaleString('en-US', { maximumFractionDigits: 2 }) } catch (e) { return String(r) }
      }
      function fmtShort(v) {
        if (typeof v !== 'number' || !isFinite(v)) return '—'
        // 向下取整：宁可少显示一点，也不把剩余额度说多。
        try { return Math.floor(v).toLocaleString('en-US') } catch (e) { return String(Math.floor(v)) }
      }
      function fmtClock(ts) {
        if (!ts) return '—'
        try { var d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0') } catch (e) { return '—' }
      }
      function quotaTone(q) {
        if (!q || !q.ok || typeof q.remaining !== 'number') return null
        if (q.remaining <= 0) return CSS.bad
        if (typeof q.total === 'number' && q.total > 0 && q.remaining / q.total < 0.15) return CSS.warn
        return CSS.ok
      }
      function quotaPartText(p) {
        if (!p) return ''
        var s = (p.name || '额度') + ' ' + fmtNum(p.remain)
        if (typeof p.size === 'number' && p.size > 0) s += '/' + fmtNum(p.size)
        return s
      }
      /** 设置页来源卡片里的「剩余额度」一行：成功显示数值 + 摘要 + 明细；失败显示原因与上次读数。 */
      function quotaLine(q) {
        if (!q) return h('div', { style: Object.assign({}, CSS.row, { marginBottom: 8, gap: 6 }) }, h('span', { style: CSS.muted }, '剩余额度'), h('span', { style: Object.assign({}, CSS.chip) }, '读取中…'))
        if (q.ok && q.kind === 'metered') {
          return h('div', { style: { marginBottom: 8 } },
            h('div', { style: Object.assign({}, CSS.row, { gap: 6 }) }, h('span', { style: CSS.muted }, '剩余额度'), h('span', { style: Object.assign({}, CSS.chip) }, q.unit ? '按量计费' : '按量计费'), h('span', { style: Object.assign({}, CSS.muted) }, q.summary || '上游不提供剩余额度读数')),
            q.note ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 3 }) }, q.note) : null
          )
        }
        if (q.ok && typeof q.remaining === 'number') {
          var main = '剩余 ' + fmtNum(q.remaining) + (q.unit ? ' ' + q.unit : '') + (typeof q.total === 'number' && q.total > 0 ? ' / ' + fmtNum(q.total) : '')
          var parts = q.parts || []
          return h('div', { style: { marginBottom: 8 } },
            h('div', { style: Object.assign({}, CSS.row, { gap: 6 }) },
              h('span', { style: CSS.muted }, '剩余额度'),
              h('span', { style: Object.assign({}, CSS.chip, quotaTone(q) || {}), title: '查询于 ' + fmtClock(q.at) + ' · 耗时 ' + (q.latencyMs || 0) + ' ms' }, main),
              q.plan ? h('span', { style: Object.assign({}, CSS.chip) }, q.plan) : null,
              q.account ? h('span', { style: Object.assign({}, CSS.muted) }, '账号 ' + q.account) : null,
              q.cached ? h('span', { style: Object.assign({}, CSS.muted) }, '连接器缓存值') : null
            ),
            q.summary ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 3 }) }, q.summary) : null,
            parts.length ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 3 }) }, '明细：' + parts.slice(0, 6).map(quotaPartText).join(' · ') + (parts.length > 6 ? ' · 等 ' + parts.length + ' 项' : '')) : null
          )
        }
        var prev = q.previous
        return h('div', { style: { marginBottom: 8 } },
          h('div', { style: Object.assign({}, CSS.row, { gap: 6 }) },
            h('span', { style: CSS.muted }, '剩余额度'),
            prev && typeof prev.remaining === 'number'
              ? h('span', { style: Object.assign({}, CSS.chip, CSS.warn), title: '上次成功读数：' + fmtClock(prev.at) }, '上次读数 ' + fmtNum(prev.remaining) + '（' + ago(prev.at) + '）')
              : h('span', { style: Object.assign({}, CSS.chip, CSS.bad) }, '暂时读不到'),
            h('span', { style: { color: '#d97706', fontSize: 12, wordBreak: 'break-word' } }, q.error || '未知错误')
          )
        )
      }

      // ───────────── 输入框右下角（conversation.input.right）额度读数 ─────────────
      // 仿 Trae / WorkBuddy 连接器的形态：一个无边框的 12px 读数按钮，点击在触发器上方弹出明细面板。
      // 只在当前会话选中的 provider 是 egg 时显示；其它连接器各自显示自己的读数，互不抢位。
      var COMPOSER_CSS = [
        '.dsm-egg-quota{display:inline-flex;align-items:center;min-width:0;max-width:100%}',
        '.dsm-egg-quota-trigger{appearance:none;display:inline-flex;align-items:center;align-self:stretch;min-width:0;padding:2px 6px;border:0;border-radius:6px;background:transparent;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#999);white-space:nowrap;cursor:pointer;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;font-family:inherit}',
        '.dsm-egg-quota-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}',
        '.dsm-egg-quota-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}',
        '.dsm-egg-quota-panel{position:fixed;z-index:1100;box-sizing:border-box;width:min(332px,calc(100vw - 24px));max-height:60vh;overflow-y:auto;padding:12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.28));border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-specific-menu,Canvas);box-shadow:var(--dsw-elevation-prominent,0 8px 32px rgba(0,0,0,.22));font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#444);text-align:left}',
        '.dsm-egg-quota-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}',
        '.dsm-egg-quota-panel-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,CanvasText);white-space:nowrap}',
        '.dsm-egg-quota-refresh{appearance:none;flex:none;padding:3px 9px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#444);font:inherit;font-size:11px;line-height:16px;cursor:pointer}',
        '.dsm-egg-quota-refresh:hover:not(:disabled){background:rgba(127,127,127,.10);color:var(--dsw-alias-label-primary,CanvasText)}',
        '.dsm-egg-quota-refresh:disabled{opacity:.55;cursor:default}',
        '.dsm-egg-quota-row{padding:7px 0;border-top:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.18))}',
        '.dsm-egg-quota-row-top{display:flex;align-items:baseline;justify-content:space-between;gap:10px}',
        '.dsm-egg-quota-name{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,CanvasText);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dsm-egg-quota-value{flex:none;font-size:12.5px;font-weight:650;color:var(--dsw-alias-label-primary,CanvasText);font-variant-numeric:tabular-nums;white-space:nowrap}',
        '.dsm-egg-quota-value.is-low{color:#d97706}',
        '.dsm-egg-quota-value.is-zero{color:#dc2626}',
        '.dsm-egg-quota-value.is-muted{font-weight:500;color:var(--dsw-alias-label-tertiary,#888)}',
        '.dsm-egg-quota-sub{margin-top:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#888);word-break:break-word}',
        '.dsm-egg-quota-err{margin-top:2px;font-size:11px;line-height:16px;color:#d97706;word-break:break-word}',
        '.dsm-egg-quota-foot{margin-top:8px;padding-top:7px;border-top:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.18));font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#888)}',
      ].join('\n')
      if (typeof document !== 'undefined' && document.head) {
        try {
          if (!document.querySelector('style[data-plugin-css="dsh-egg/composer-quota.css"]')) {
            var styleTag = document.createElement('style')
            styleTag.dataset.plugin = 'dsh-egg'
            styleTag.dataset.pluginCss = 'dsh-egg/composer-quota.css'
            styleTag.textContent = COMPOSER_CSS
            document.head.appendChild(styleTag)
          }
        } catch (e) { /* 样式注入失败不影响读数（布局略走样） */ }
      }

      function quotaIsLow(q) { return q && q.ok && typeof q.remaining === 'number' && q.remaining > 0 && typeof q.total === 'number' && q.total > 0 && q.remaining / q.total < 0.15 }
      function isZeroQuota(q) { return q && q.ok && typeof q.remaining === 'number' && q.remaining <= 0 }
      function quotaErrorTone(q) { return !q || !q.ok }

      /** 单行紧凑读数：🥚 剩余 WB 1,619 · 千问 476 · Trae 1,800 · MM 1,200 · Qoder 389 · SCNet 按量 */
      function EggQuotaBadge() {
        var [data, setData] = useState(null)
        var [failed, setFailed] = useState('')
        var [busy, setBusy] = useState(false)
        var [open, setOpen] = useState(false)
        var [pos, setPos] = useState({ left: 16, bottom: 52, top: null })
        var rootRef = useRef(null)
        var panelRef = useRef(null)
        var mounted = useRef(true)
        var inflight = useRef(false)
        var load = useCallback(function (refresh) {
          if (inflight.current) return
          inflight.current = true
          if (refresh) setBusy(true)
          request('/quota' + (refresh ? '?refresh=1' : '')).then(function (r) {
            if (!mounted.current) return
            if (r && r.sources) { setData(r); setFailed('') }
            else setFailed((r && r.error) || '响应为空')
          }).catch(function (e) {
            if (mounted.current) setFailed(String(e && e.message || e))
          }).then(function () {
            inflight.current = false
            if (mounted.current) setBusy(false)
          })
        }, [])
        useEffect(function () {
          mounted.current = true
          load(false)
          var timer = setInterval(function () {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            load(false)
          }, QUOTA_POLL_MS)
          return function () { mounted.current = false; clearInterval(timer) }
        }, [load])
        useEffect(function () {
          if (!open) return undefined
          function onDown(e) {
            var a = rootRef.current, b = panelRef.current
            if (b && typeof b.contains === 'function' && b.contains(e.target)) return
            if (a && a.contains(e.target)) return
            setOpen(false)
          }
          function onKey(e) { if (e.key === 'Escape') setOpen(false) }
          function onResize() { setOpen(false) }
          document.addEventListener('pointerdown', onDown, true)
          document.addEventListener('keydown', onKey)
          window.addEventListener('resize', onResize)
          return function () { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize) }
        }, [open])
        function place() {
          try {
            var el = rootRef.current
            if (!el) return
            var r = el.getBoundingClientRect()
            var w = Math.min(332, window.innerWidth - 24)
            var left = Math.max(12, Math.min(r.right - w, window.innerWidth - w - 12))
            var above = r.top > 260
            setPos(above ? { left: left, bottom: window.innerHeight - r.top + 8, top: null } : { left: left, top: r.bottom + 8, bottom: null })
          } catch (e) {}
        }
        function toggle() {
          if (!open) { place(); load(false) }
          setOpen(!open)
        }
        var sources = (data && data.sources) || {}
        var any = QUOTA_ORDER.some(function (id) { return !!sources[id] })
        var textSpans = []
        if (any) {
          textSpans.push(h('span', { key: 'prefix' }, '🥚 剩余 '))
          QUOTA_ORDER.forEach(function (id, idx) {
            var q = sources[id]
            if (!q) return
            if (idx > 0) textSpans.push(h('span', { key: 'sep' + id }, ' · '))
            var label = QUOTA_SHORT[id] || id
            var val, tone = null
            if (q.ok && typeof q.remaining === 'number') {
              val = fmtShort(q.remaining)
              if (isZeroQuota(q)) tone = { color: '#dc2626' }
              else if (quotaIsLow(q)) tone = { color: '#d97706' }
            } else if (q.ok) val = '按量'
            else if (q.previous && typeof q.previous.remaining === 'number') { val = fmtShort(q.previous.remaining) + '(旧)'; tone = { color: '#d97706' } }
            else val = '—'
            textSpans.push(h('span', { key: id, style: tone || (q.ok ? null : { color: '#d97706' }) }, label + ' ' + val))
          })
        } else if (failed) {
          textSpans.push(h('span', { key: 'err', style: { color: '#d97706' } }, '🥚 额度 —'))
        } else {
          textSpans.push(h('span', { key: 'loading' }, '🥚 额度 …'))
        }
        var tipLines = ['免费鸡蛋 · 各来源剩余额度（点击查看明细）']
        QUOTA_ORDER.forEach(function (id) {
          var q = sources[id]
          if (!q) return
          if (q.ok && typeof q.remaining === 'number') tipLines.push((q.emoji || '') + ' ' + (q.label || id) + '：剩余 ' + fmtNum(q.remaining) + ' ' + (q.unit || '') + (typeof q.total === 'number' && q.total > 0 ? ' / ' + fmtNum(q.total) : ''))
          else if (q.ok) tipLines.push((q.emoji || '') + ' ' + (q.label || id) + '：' + (q.summary || '按量计费'))
          else tipLines.push((q.emoji || '') + ' ' + (q.label || id) + '：读不到（' + (q.error || '') + '）')
        })
        var panel = null
        if (open && ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined') {
          var rows = QUOTA_ORDER.map(function (id) {
            var q = sources[id]
            if (!q) return null
            var rightText, valueCls = 'dsm-egg-quota-value'
            if (q.ok && typeof q.remaining === 'number') {
              rightText = fmtNum(q.remaining) + (q.unit ? ' ' + q.unit : '')
              if (isZeroQuota(q)) valueCls += ' is-zero'
              else if (quotaIsLow(q)) valueCls += ' is-low'
            } else if (q.ok) { rightText = '按量计费'; valueCls += ' is-muted' }
            else { rightText = '—'; valueCls += ' is-muted' }
            var parts = (q.ok && Array.isArray(q.parts)) ? q.parts.filter(function (p) { return p && typeof p.remain === 'number' && p.remain > 0 }) : []
            return h('div', { key: id, className: 'dsm-egg-quota-row' },
              h('div', { className: 'dsm-egg-quota-row-top' },
                h('span', { className: 'dsm-egg-quota-name' }, (q.emoji || '🥚') + ' ' + (SOURCE_LABEL_FALLBACK[id] || q.label || id) + (q.plan ? ' · ' + q.plan : '')),
                h('span', { className: valueCls }, rightText)
              ),
              q.ok
                ? (q.summary ? h('div', { className: 'dsm-egg-quota-sub' }, q.summary) : null)
                : h('div', { className: 'dsm-egg-quota-err' }, q.error || '读取失败'),
              !q.ok && q.previous && typeof q.previous.remaining === 'number'
                ? h('div', { className: 'dsm-egg-quota-sub' }, '上次读数 ' + fmtNum(q.previous.remaining) + ' ' + (q.unit || '') + '（' + ago(q.previous.at) + '，仅供参考）')
                : null,
              q.ok && parts.length ? h('div', { className: 'dsm-egg-quota-sub' }, '明细：' + parts.slice(0, 5).map(quotaPartText).join(' · ') + (parts.length > 5 ? ' · 等 ' + parts.length + ' 项' : '')) : null
            )
          })
          if (failed) rows.push(h('div', { key: 'top-err', className: 'dsm-egg-quota-err', style: { paddingTop: 6 } }, '刷新失败：' + failed))
          panel = ReactDOM.createPortal(h('div', { ref: panelRef, className: 'dsm-egg-quota-panel', role: 'dialog', 'aria-label': '免费鸡蛋各来源剩余额度', style: { left: pos.left, ...(pos.top !== null ? { top: pos.top } : { bottom: pos.bottom }) } },
            h('div', { className: 'dsm-egg-quota-panel-head' },
              h('span', { className: 'dsm-egg-quota-panel-title' }, '🥚 各来源剩余额度'),
              h('button', { type: 'button', className: 'dsm-egg-quota-refresh', disabled: busy, onClick: function (e) { e.stopPropagation(); load(true) } }, busy ? '刷新中…' : '刷新')
            ),
            rows.length ? rows : h('div', { className: 'dsm-egg-quota-sub' }, failed ? '读取失败：' + failed : '正在读取各来源额度…'),
            h('div', { className: 'dsm-egg-quota-foot' }, (data && data.at ? '更新于 ' + fmtClock(data.at) + ' · ' : '') + '每 3 分钟自动刷新 · 各来源各自的积分单位，不可跨家相加')
          ), document.body)
        }
        return h('div', { ref: rootRef, className: 'dsm-egg-quota' },
          h('button', { type: 'button', className: 'dsm-egg-quota-trigger', title: tipLines.join('\n'), 'aria-haspopup': 'dialog', 'aria-expanded': open, onClick: toggle }, textSpans),
          panel
        )
      }

      var SOURCE_LABEL_FALLBACK = { workbuddy: 'WorkBuddy 国内', 'workbuddy-global': 'WorkBuddy 国际', qwenwork: '千问办公', trae: 'Trae CN', minimaxcode: 'MiniMax Code 国内', qoder: 'Qoder 国际', scnet: 'SCNET' }

      /** 门控：只有当前会话的模型来自 egg 时才渲染读数（其它连接器选中时把位置让出来，仿 Trae/WorkBuddy 的 Gate）。 */
      function EggQuotaGate(props) {
        // 宿主没给 useProjection 时无从判断归属，直接显示（读数本身就是 egg 的聚合额度）。
        if (typeof props.useProjection !== 'function') return h(EggQuotaBadge, null)
        var projection
        try { projection = props.useProjection('modelSelection') } catch (e) { projection = undefined }
        var sel = projection && (projection.next || projection.lastUsed || projection.current)
        var provider = sel && sel.provider
        // 已明确知道选中的是别家 provider → 让位（Trae / WorkBuddy 各自的读数会显示）。
        if (typeof provider === 'string' && provider !== '' && provider !== 'egg') return null
        return h(EggQuotaBadge, null)
      }

      function SourceCard(props) {
        var s = props.source
        var onStatus = props.onStatus
        var onProbe = props.onProbe
        var busy = props.busy
        var q = props.quota
        var [priority, setPriority] = useState(String(s.priority))
        var [weight, setWeight] = useState(String(s.weight))
        var [autoModel, setAutoModel] = useState(s.representative || (s.autoModels && s.autoModels[0]) || '')
        var [probeText, setProbeText] = useState('')
        var [probeState, setProbeState] = useState(null)
        useEffect(function () { setPriority(String(s.priority)); setWeight(String(s.weight)) }, [s.priority, s.weight])
        useEffect(function () { if (s.representative) setAutoModel(s.representative) }, [s.representative])

        var statusChip
        if (!s.enabled) statusChip = h('span', { style: Object.assign({}, CSS.chip) }, '已停用')
        else if (!s.available) statusChip = h('span', { style: Object.assign({}, CSS.chip, CSS.warn) }, '不可用：' + (s.reason || '未知'))
        else if (s.cooling) statusChip = h('span', { style: Object.assign({}, CSS.chip, CSS.warn) }, '冷却中')
        else statusChip = h('span', { style: Object.assign({}, CSS.chip, CSS.ok) }, '可用')

        var st = s.stats || {}
        var rate = st.attempts > 0 ? Math.round((st.successes / st.attempts) * 100) + '%' : '—'

        async function save() {
          await onStatus({ id: s.id, priority: Number(priority) || 0, weight: Number(weight) || 1, autoModel: autoModel || undefined })
        }
        async function probe() {
          setProbeState({ running: true })
          var r = await onProbe(s.id, s.id) // 用来源自己的自动模型
          setProbeState(r)
          if (r && r.text) setProbeText(r.text)
        }
        return h('div', { style: CSS.card },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: CSS.cardTitle },
              h('span', null, (s.emoji || '🥚') + ' ' + s.label),
              statusChip,
              h('span', { style: Object.assign({}, CSS.chip) }, COST_LABEL[s.cost] || s.cost),
              h('span', { style: Object.assign({}, CSS.chip) }, KIND_LABEL[s.kind] || s.kind)
            ),
            h('div', { style: CSS.row },
              h('button', { type: 'button', style: s.enabled ? CSS.btn : CSS.btnPrimary, disabled: busy, onClick: function () { onStatus({ id: s.id, enabled: !s.enabled }) } }, s.enabled ? '停用' : '启用'),
              h('button', { type: 'button', style: CSS.btn, disabled: busy, onClick: probe }, probeState && probeState.running ? '测试中…' : '测一下')
            )
          ),
          s.note ? h('div', { style: Object.assign({}, CSS.muted, { marginBottom: 6 }) }, s.note) : null,
          !s.available && s.reason ? h('div', { style: { color: '#d97706', fontSize: 12, marginBottom: 6 } }, '⚠ ' + s.reason) : null,
          quotaLine(q),
          h('div', { style: Object.assign({}, CSS.row, { marginBottom: 6 }) },
            h('span', { style: CSS.muted }, '代表模型'),
            h('select', { style: CSS.select, value: autoModel, onChange: function (e) { setAutoModel(e.target.value) } },
              (s.autoModels || []).map(function (m) { var lbl = s.knownModelLabels && s.knownModelLabels[m]; return h('option', { key: m, value: m }, lbl && lbl !== m ? lbl + ' (' + m + ')' : m) }),
              s.knownModels && s.knownModels.length > 0 && s.autoModels.indexOf(s.representative) < 0 && s.representative
                ? h('option', { key: s.representative, value: s.representative }, s.representative + '（自动发现）')
                : null
            ),
            s.representative ? h('span', { style: Object.assign({}, CSS.chip, CSS.ok), title: '当前实际生效的代表模型（服务端）' }, '生效：' + (s.representativeLabel || s.representative) + (s.representativeLabel && s.representativeLabel !== s.representative ? ' (' + s.representative + ')' : '')) : null,
            h('span', { style: CSS.muted }, '优先级'),
            h('input', { type: 'number', style: CSS.input, value: priority, onChange: function (e) { setPriority(e.target.value) } }),
            h('span', { style: CSS.muted }, '权重'),
            h('input', { type: 'number', style: CSS.input, value: weight, onChange: function (e) { setWeight(e.target.value) } }),
            h('button', { type: 'button', style: CSS.btnPrimary, disabled: busy, onClick: save }, '保存'),
            s.cooling || st.failures > 0 ? h('button', { type: 'button', style: CSS.btn, disabled: busy, onClick: function () { onStatus({ id: s.id, resetHealth: true }) } }, '重置健康') : null
          ),
          h('div', { style: Object.assign({}, CSS.muted, { display: 'flex', gap: 12, flexWrap: 'wrap' }) },
            h('span', null, '精选模型：' + (s.knownModels ? s.knownModels.length : 0) + ' 个（多模态 · 1M）'),
            h('span', null, '调用：' + (st.attempts || 0) + ' 次 · 成功 ' + (st.successes || 0) + ' · 失败 ' + (st.failures || 0) + ' · 成功率 ' + rate + (st.failovers ? ' · 转移 ' + st.failovers : '')),
            st.lastUsedAt ? h('span', null, '最近使用 ' + ago(st.lastUsedAt) + (st.lastLatencyMs ? ' · ' + st.lastLatencyMs + ' ms' : '')) : null,
            st.lastError ? h('span', { title: st.lastError, style: { color: '#d97706' } }, '最近错误：' + String(st.lastError).slice(0, 70)) : null
          ),
          probeState && !probeState.running ? h('div', { style: { marginTop: 8, padding: '6px 9px', borderRadius: 8, background: probeState.ok ? 'rgba(46,160,67,0.10)' : 'rgba(220,80,80,0.10)', fontSize: 12.2 } },
            probeState.ok
              ? h('div', null, '✓ ' + probeState.elapsedMs + ' ms · 来源 ' + (probeState.decision && probeState.decision.picked || '?') + ' · 模型 ' + (probeState.decision && probeState.decision.model || probeState.model) + ' · 用量 ' + JSON.stringify(probeState.usage || {}))
              : h('div', null, '✗ ' + probeState.elapsedMs + ' ms · ' + (probeState.error || '失败')),
            probeState.text ? h('div', { style: { marginTop: 4, whiteSpace: 'pre-wrap' } }, '回复：' + probeState.text) : null,
            probeState.reasoning ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 4 }) }, '思考节选：' + probeState.reasoning.slice(0, 120)) : null
          ) : null
        )
      }

      function EggSettings() {
        var [status, setStatus] = useState(null)
        var [error, setError] = useState('')
        var [notice, setNotice] = useState('')
        var [busy, setBusy] = useState(false)
        var [probeText, setProbeText] = useState('')
        var [probeResult, setProbeResult] = useState(null)
        var [quota, setQuota] = useState(null)
        var [quotaBusy, setQuotaBusy] = useState(false)

        var load = useCallback(function () {
          request('/status').then(function (s) { setStatus(s); setError('') }).catch(function (e) { setError(String(e && e.message || e)) })
        }, [])
        var loadQuota = useCallback(function (refresh) {
          if (refresh) setQuotaBusy(true)
          return request('/quota' + (refresh ? '?refresh=1' : '')).then(function (r) {
            if (r && r.sources) setQuota(r)
            setQuotaBusy(false)
          }).catch(function (e) {
            setQuota(function (old) { return old && old.sources && Object.keys(old.sources).length ? old : { ok: false, error: String(e && e.message || e), sources: {}, at: Date.now() } })
            setQuotaBusy(false)
          })
        }, [])
        useEffect(function () {
          load(); loadQuota(false)
          var timer = setInterval(function () { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return; loadQuota(false) }, QUOTA_POLL_MS)
          return function () { clearInterval(timer) }
        }, [load, loadQuota])

        async function run(fn, okMsg) {
          setBusy(true); setNotice(''); setError('')
          try { var r = await fn(); if (r && r.status) setStatus(r.status); else if (r && r.order) setStatus(r); setNotice(okMsg || '已保存'); return r }
          catch (e) { setError(String(e && e.message || e)); return null }
          finally { setBusy(false) }
        }
        var onStatus = function (patch) { return run(function () { return request('/source', 'POST', patch) }, patch && patch.resetHealth ? '已重置健康状态' : '已更新') }
        var onProbe = async function (source, model) {
          try {
            var r = await request('/probe', 'POST', { source: source, model: model, prompt: probeText || undefined })
            return r
          } catch (e) { return { ok: false, elapsedMs: 0, error: String(e && e.message || e) } }
        }
        async function probeAuto() {
          setBusy(true); setProbeResult(null); setNotice('')
          try { var r = await onProbe('auto', 'auto'); setProbeResult(r); load() } finally { setBusy(false) }
        }
        async function doCheckin() {
          var r = await run(function () { return request('/checkin', 'POST', {}) }, '已完成签到检查（Trae / MiniMax 只读直签）')
          if (r && Array.isArray(r.results)) {
            var parts = r.results.map(function (x) {
              var name = x.label || x.source || '?'
              return name + ': ' + (x.message || x.error || x.state || '')
            })
            setNotice('签到结果：' + parts.join(' ｜ '))
          }
        }

        if (!status) return h('div', { style: CSS.page },
          error
            ? h('div', { style: { borderRadius: 12, padding: '14px 16px', background: 'rgba(255,176,32,0.12)', border: '1px solid rgba(255,176,32,0.4)' } },
                h('div', { style: { fontWeight: 650, marginBottom: 6 } }, '🥚 免费鸡蛋 · 状态读取失败'),
                h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12.5 } }, error),
                h('div', { style: Object.assign({}, CSS.muted, { marginTop: 8 }) }, '若显示 HTTP 400：多为正在运行的 DSH 仍是加载旧版 egg 的宿主进程，请完全退出 DSH（托盘右键退出/任务管理器结束 DeepSeek Harness.exe）后重新打开。'),
                h('div', { style: CSS.row, marginTop: 10 },
                  h('button', { type: 'button', style: CSS.btnPrimary, onClick: load }, '重试'),
                  h('button', { type: 'button', style: CSS.btn, disabled: busy, onClick: function () { run(function () { return request('/health-reset', 'POST', {}) }, '已重置全部健康状态') } }, '重置全部健康')
                )
              )
            : h('div', { style: CSS.muted }, '正在加载 免费鸡蛋 …'))
        // 已有数据但后续操作失败时：错误横幅放到顶部（见下方 error 横幅），不覆盖已加载的界面。

        var route = status.route || {}
        var active = (status.sources || []).filter(function (s) { return s.available && s.enabled })
        return h('div', { style: CSS.page },
          h('div', { style: CSS.hero },
            h('h2', { style: CSS.title }, '🥚 免费鸡蛋 · 聚合分发', h('span', { style: Object.assign({}, CSS.chip, CSS.ok) }, 'provider: ' + status.providerId)),
            h('p', { style: CSS.sub }, '把散落在各家 App 的额度做成一支可调度的鸡蛋篮：按优先级、权重与健康状态动态分发；一家限流/额度用完自动换下一家（仅在本轮尚未输出内容时）。'),
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 8, gap: 6 }) },
              h('span', { style: CSS.muted }, '当前可用：'),
              active.length ? active.map(function (s) { return h('span', { key: s.id, style: Object.assign({}, CSS.chip, CSS.ok) }, (s.emoji || '🥚') + ' ' + s.label) })
                : h('span', { style: Object.assign({}, CSS.chip, CSS.bad) }, '没有可用来源')
            ),
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 8, gap: 6 }) },
              h('span', { style: CSS.muted }, '剩余额度：'),
              quota && quota.sources && Object.keys(quota.sources).length
                ? QUOTA_ORDER.map(function (id) {
                    var q = quota.sources[id]
                    if (!q) return null
                    if (q.ok && typeof q.remaining === 'number') return h('span', { key: id, style: Object.assign({}, CSS.chip, quotaTone(q) || {}), title: (q.label || id) + ' · 剩余 ' + fmtNum(q.remaining) + ' ' + (q.unit || '') + (q.summary ? ' · ' + q.summary : '') }, (q.emoji || '🥚') + ' ' + fmtNum(q.remaining) + ' ' + (q.unit || ''))
                    if (q.ok) return h('span', { key: id, style: Object.assign({}, CSS.chip), title: q.summary || '' }, (q.emoji || '🥚') + ' 按量')
                    return h('span', { key: id, style: Object.assign({}, CSS.chip, CSS.warn), title: q.error || '' }, (q.emoji || '🥚') + ' —')
                  })
                : h('span', { style: Object.assign({}, CSS.chip) }, quota && quota.error ? '读取失败：' + String(quota.error).slice(0, 80) : '读取中…'),
              h('button', { type: 'button', style: CSS.btn, disabled: quotaBusy, onClick: function () { loadQuota(true) } }, quotaBusy ? '刷新中…' : '刷新额度'),
              quota && quota.at ? h('span', { style: CSS.muted }, '更新于 ' + ago(quota.at)) : null
            )
          ),
          error ? h('div', { style: { padding: '8px 10px', borderRadius: 8, background: 'rgba(220,80,80,0.12)', color: '#b91c1c', fontSize: 12.5 } }, '错误：' + error) : null,
          notice ? h('div', { style: { padding: '8px 10px', borderRadius: 8, background: 'rgba(46,160,67,0.12)', fontSize: 12.5 } }, notice) : null,

          h('div', { style: CSS.card },
            h('div', { style: CSS.cardTitle }, '🎛 分发策略'),
            h('div', { style: Object.assign({}, CSS.row, { marginBottom: 8 }) },
              h('span', { style: CSS.muted }, '模式'),
              h('select', { style: CSS.select, value: route.mode, onChange: function (e) { run(function () { return request('/route', 'POST', { mode: e.target.value }) }, '路由模式已切换') } },
                Object.keys(MODE_LABEL).map(function (k) { return h('option', { key: k, value: k }, MODE_LABEL[k]) })
              ),
              h('span', { style: CSS.muted }, '最多尝试'),
              h('select', { style: CSS.select, value: String(route.maxAttempts), onChange: function (e) { run(function () { return request('/route', 'POST', { maxAttempts: Number(e.target.value) }) }, '已更新') } },
                [1, 2, 3, 4, 5, 6, 8].map(function (n) { return h('option', { key: n, value: String(n) }, n + ' 家') })
              ),
              h('span', { style: CSS.muted }, '失败冷却'),
              h('select', { style: CSS.select, value: String(route.cooldownMs), onChange: function (e) { run(function () { return request('/route', 'POST', { cooldownMs: Number(e.target.value) }) }, '已更新') } },
                [[30000, '30 秒'], [60000, '1 分钟'], [180000, '3 分钟'], [600000, '10 分钟']].map(function (p) { return h('option', { key: p[0], value: String(p[0]) }, p[1]) })
              ),
              h('label', { style: Object.assign({}, CSS.row, { gap: 4 }) },
                h('input', { type: 'checkbox', checked: route.allowPaid === true, onChange: function (e) { run(function () { return request('/route', 'POST', { allowPaid: e.target.checked }) }, e.target.checked ? '已允许计费来源参与自动分发' : '已禁止计费来源参与自动分发') } }),
                h('span', { style: CSS.muted }, '允许计费来源参与 auto（可能扣现金）')
              ),
              h('button', { type: 'button', style: CSS.btn, disabled: busy, onClick: function () { run(function () { return request('/health-reset', 'POST', {}) }, '已重置全部健康状态') } }, '重置全部健康')
            ),
            h('div', { style: CSS.muted, marginBottom: 4 }, '当前自动分发顺序（点击 × 移除置顶；未置顶的按优先级降序）：'),
            h('div', { style: Object.assign({}, CSS.row, { gap: 6 }) },
              (status.order || []).map(function (o, i) {
                var pinned = (route.preferred || []).indexOf(o.id) >= 0
                return h('span', { key: o.id, style: Object.assign({}, CSS.chip, pinned ? CSS.ok : {}) },
                  (i + 1) + '. ' + o.label + ' · P' + o.priority + (pinned ? ' · 置顶' : ''),
                  pinned ? h('button', { type: 'button', style: { border: 'none', background: 'transparent', cursor: 'pointer', padding: '0 2px', color: 'inherit' }, title: '取消置顶', onClick: function () { run(function () { return request('/route', 'POST', { preferred: route.preferred.filter(function (x) { return x !== o.id }) }) }, '已更新置顶顺序') } }, '×') : null
                )
              }),
              status.order && status.order.length === 0 ? h('span', { style: Object.assign({}, CSS.chip, CSS.bad) }, '无可用来源') : null
            ),
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 8 }) },
              (status.sources || []).filter(function (s) { return s.available && s.enabled && (route.preferred || []).indexOf(s.id) < 0 }).map(function (s) {
                return h('button', { key: s.id, type: 'button', style: CSS.btn, disabled: busy, onClick: function () { run(function () { return request('/route', 'POST', { preferred: (route.preferred || []).concat([s.id]) }) }, '已置顶 ' + s.label) } }, '置顶 ' + s.label)
              })
            ),
            (status.excluded && status.excluded.length) ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 8 }) }, '未参与自动分发：' + status.excluded.map(function (x) { return x.id + '（' + x.reason + '）' }).join('、')) : null,
            status.lastDecision ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 6 }) }, '最近一次分发：' + ago(status.lastDecision.at) + ' → ' + status.lastDecision.picked + ' / ' + status.lastDecision.model + (status.lastDecision.tried && status.lastDecision.tried.length > 1 ? '（尝试过 ' + status.lastDecision.tried.join(' → ') + '）' : '')) : null
          ),

          h('div', { style: CSS.card },
            h('div', { style: CSS.cardTitle }, '🧪 试一发（auto 自动分发）'),
            h('textarea', { style: CSS.textarea, placeholder: '可选：自定义测试提示词（默认让模型只回复「收到。」）', value: probeText, onChange: function (e) { setProbeText(e.target.value) } }),
            h('div', { style: Object.assign({}, CSS.row, { marginTop: 6 }) },
              h('button', { type: 'button', style: CSS.btnPrimary, disabled: busy, onClick: probeAuto }, busy ? '调用中…' : '走 🥚 auto 试一发'),
              h('button', { type: 'button', style: CSS.btn, disabled: busy, onClick: doCheckin }, '一键签到（Trae / MiniMax）'),
              h('span', { style: CSS.muted }, '引擎 ' + (status.engine && status.engine.reachable ? '✓ ' + status.engine.models + ' 模型' : '✗ 不可达') + ' · 宿主 provider ' + ((status.host && status.host.providers) || []).length + ' 个')
            ),
            probeResult ? h('div', { style: { marginTop: 8, padding: '6px 9px', borderRadius: 8, background: probeResult.ok ? 'rgba(46,160,67,0.10)' : 'rgba(220,80,80,0.10)', fontSize: 12.2 } },
              probeResult.ok
                ? h('div', null, '✓ ' + probeResult.elapsedMs + ' ms · 命中 ' + (probeResult.decision && probeResult.decision.picked) + ' / ' + (probeResult.decision && probeResult.decision.model) + ' · 用量 ' + JSON.stringify(probeResult.usage || {}))
                : h('div', null, '✗ ' + probeResult.elapsedMs + ' ms · ' + (probeResult.error || '失败')),
              probeResult.text ? h('div', { style: { marginTop: 4, whiteSpace: 'pre-wrap' } }, '回复：' + probeResult.text) : null,
              probeResult.decision && probeResult.decision.tried && probeResult.decision.tried.length > 1 ? h('div', { style: Object.assign({}, CSS.muted, { marginTop: 4 }) }, '尝试链：' + probeResult.decision.tried.join(' → ')) : null
            ) : null
          ),

          h('div', { style: Object.assign({}, CSS.row, { justifyContent: 'space-between' }) },
            h('h3', { style: { margin: 0, fontSize: 14 } }, '🥚 鸡蛋来源（' + (status.sources || []).length + '）'),
            h('button', { type: 'button', style: CSS.btn, onClick: function () { load(); loadQuota(false) } }, '刷新状态')
          ),
          (status.sources || []).map(function (s) { return h(SourceCard, { key: s.id, source: s, quota: quota && quota.sources ? quota.sources[s.id] : null, onStatus: onStatus, onProbe: onProbe, busy: busy }) }),
          h('details', { style: Object.assign({}, CSS.card) },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '模型 id 怎么用（DSH 模型选择器里的「🥚 免费鸡蛋」分组）'),
            h('div', { style: Object.assign({}, CSS.muted, { marginTop: 6, lineHeight: 1.8 }) },
              h('div', null, h('span', { style: CSS.code }, 'auto'), ' —— 自动分发：按上面的顺序挑一家，失败自动换下一家'),
              h('div', null, h('span', { style: CSS.code }, '<来源>'), '（如 ', h('span', { style: CSS.code }, 'trae'), '、', h('span', { style: CSS.code }, 'scnet'), '）—— 固定该来源，并自动选它的代表模型'),
              h('div', null, h('span', { style: CSS.code }, '<来源>/<模型>'), ' —— 固定来源的指定模型，例如 ', h('span', { style: CSS.code }, 'trae/DeepSeek-V4-Flash-Official'), '、', h('span', { style: CSS.code }, 'scnet/DeepSeek-V4.1-Flash-1017'), '、', h('span', { style: CSS.code }, 'workbuddy/workbuddy/deepseek-v4.1-flash'), '、', h('span', { style: CSS.code }, 'qwenwork/deepseek-flash'))
            )
          )
        )
      }

      var name = 'dsh-egg'
      var inject = ['slots']
      function apply(ctx) {
        try {
          ctx.slots.inject('settings.section', function () {
            return ctx.slots.register({ name: 'settings.section', id: 'dsh-egg', order: 46, label: function () { return '免费鸡蛋' } }, EggSettings)
          })
        } catch (e) { console.warn('[dsh-egg] 设置页注册失败', e) }
        // 输入框右下角（模型选择器左侧）的剩余额度读数：列表槽位，与 Trae/WorkBuddy 的读数并列。
        // order 取 9（晚于 trae/workbuddy 的 4），它们选中自己的 provider 时渲染、否则返回 null；
        // 本插件只在会话选中 egg 时渲染，所以实际同一时刻只有一枚读数。
        try {
          ctx.slots.inject('conversation.input.right', function () {
            return ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-egg-composer-quota', order: 9 }, EggQuotaGate)
          })
        } catch (e) { console.warn('[dsh-egg] 输入框额度读数注册失败', e) }
      }
      module.exports = { name: name, inject: inject, apply: apply }
      return module.exports
    },
  })
})()
