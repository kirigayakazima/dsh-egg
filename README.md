# 🥚 DSH 免费鸡蛋（dsh-egg）

把散落在各家桌面 App / API 里的模型额度，做成一篮可调度的“免费鸡蛋”接进 DeepSeek Harness。

- **只暴露一个 provider：`egg`**。在 DSH 模型选择器里选 `🥚 免费鸡蛋`，由路由器按优先级、健康和可用性在各家之间动态选择，内容输出前失败会自动换下一家。
- **每厂家只留 3 个多模态精选**：第 1 个是主力（有 DeepSeek-V4.1-Flash-1214 的通道就放 1214），后 2 个是支持图像、价格低的备用。
- **思考强度**：按 DSH 的 `reasoning.efforts` 契约声明上游真实支持的档位（低/中/高/超高/最大），随请求原样下传。
- **1M 上下文**：对外声明统一抬到 1,000,000。
- **额度读数**：不调模型、不写凭据，只读各来源的积分/额度接口。

## 当前精选模型（配置 v6）

| 厂家 | 主力 | 备用 1 | 备用 2 |
|---|---|---|---|
| 🐝 WorkBuddy 国内 | DeepSeek-V4.1-Flash-1214（`deepseek-v4.1-flash`，1M/128K） | GLM-5.3-Flash（1M） | MiniMax-M3.1-Flash（1M） |
| 🍊 千问办公 QwenWork | DeepSeek-V4.1-Flash-1214（`deepseek-flash`，0.1×，1M） | DeepSeek-V4-Pro（0.2×） | Qwen3.8-Flash（0.1×） |
| 🧣 Trae CN | DeepSeek-V4.1-Flash（`deepseek-v4.1-flash`，0.06×） | GLM-5.3-Flash（0.08×） | Qwen3.8-Flash（0.08×） |
| 🦊 MiniMax Code 国内 | DeepSeek-V4.1-Flash-1214（`DeepSeek-Flash`） | MiniMax-M3.1-Flash | MiniMax-M3 |
| 🟢 Qoder 国际 | DeepSeek-V4.1-Flash-1214（`dfmodel`，0.1×） | Qwen3.8-Flash（免费 0×） | GLM-5.3-Flash（0.1×） |

说明：

- `GLM-5.3` 与 `GLM-5.3-Flash` 不同；后者才是多模态视觉模型。是否支持图像以各通道目录声明为准。
- Trae 目录里虽能看到 `deepseek-v4.1-flash-1214`，但插件用的 `llm_utils_chat` 网关对该 config 报 4001 / 对该账号报 4011，**未列入可用列表**；Trae 第一位是真实可调用的 `deepseek-v4.1-flash`。
- SCNET 超算互联网在 dsh-model 引擎元数据里 32 个模型全部是纯文本（`input-modalities: text`），不符合“多模态”条件，默认停用，不展示、不参与路由。

## 思考强度

`resolveModel()` 返回 DSH 要求的：

```js
reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }, { id: 'max', name: '最大' }], defaultEffort: 'high' }
```

档位抄自各上游适配器的真实声明，不凭空多写一档：

| 模型 | 档位 | 默认 |
|---|---|---|
| WorkBuddy `deepseek-v4.1-flash` / `glm-5.3-flash` | low / high / max | high |
| WorkBuddy `minimax-m3.1-flash` | low / medium / high / xhigh / max | high |
| Trae 三个精选 | low / high / xhigh | high |
| Qoder `dfmodel` | low / high / max | high |
| Qoder `qfmodel` | low / medium / xhigh | medium |
| Qoder `gfmodel` | high / max | high |
| QwenWork `deepseek-flash` / `deepseek-v4-pro` | low / high / max | high |
| MiniMax `DeepSeek-Flash` / `MiniMax-M3.1-Flash` | low / medium / high / xhigh / max | high |
| 置顶 `DeepSeek-V4.1-Flash-1214` / `auto` | low / high / max、low / high | high |

QwenWork 的 `qwen3.8-flash` 与 MiniMax 的 `MiniMax-M3` 上游只声明了常开思考、没有可选档位，因此不声明 `reasoning`，不伪造档位。

## 路由与限流

运行配置 `~/.dsh-egg/config.json`：

```json
{
  "route": { "mode": "priority", "maxAttempts": 4, "cooldownMs": 60000, "allowPaid": false, "preferred": [] }
}
```

- **鸡蛋自己不限速**：没有 RPM/TPM/并发上限，不会主动减速或排队。
- `maxAttempts: 4`：一次调用在失败后最多换 4 个来源；`auto` 默认顺序 WorkBuddy → QwenWork → Trae → MiniMax → Qoder。
- **来源冷却**：失败一次 60s，连续失败 60→120→240……封顶 30 分钟；成功后立即清零。冷却按来源共享。全部来源都在冷却时会忽略冷却按优先级再试一轮。
- **内容输出前才换源**：遇到第一个 `text-delta / reasoning-delta / tool-call-delta` 即视为已开始输出，之后不再换源。
- 交给 DSH 的 `providerRetryPolicy`：`normal`、`maxRetries: 2`，可重试 `MODEL_POOL_BUSY / QUEUED / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT / EMPTY_RESPONSE / UPSTREAM_ERROR`。
- 上游常见的限流/排队：Trae `4011`；QwenWork `MODEL_POOL_BUSY / QUEUED`；WorkBuddy、Qoder、MiniMax 的 HTTP 429 / 繁忙。没有可写死的固定 RPM，交给冷却和失败转移处理。
- 置顶 `DeepSeek-V4.1-Flash-1214` 跨来源候选顺序：WorkBuddy → QwenWork → MiniMax → Qoder。点某个厂家的具体模型行是指定来源，不跨家换源。

## 模型选择器长什么样

共 17 行：

```
🎯 DeepSeek-V4.1-Flash-1214 · 主力       跨厂家置顶
🥚 自动分发（按厂家优先级）
🐝 WorkBuddy 国内 · DeepSeek-V4.1-Flash-1214 (deepseek-v4.1-flash)   [主力]
🐝 WorkBuddy 国内 · GLM-5.3-Flash (glm-5.3-flash)                    [备用]
🐝 WorkBuddy 国内 · MiniMax-M3.1-Flash (minimax-m3.1-flash)          [备用]
🍊 千问办公 QwenWork · …（3 个）
🧣 Trae CN · …（3 个）
🦊 MiniMax Code 国内 · …（3 个）
🟢 Qoder 国际 · …（3 个）
```

模型 id 形如 `workbuddy/deepseek-v4.1-flash`、`qoder/dfmodel`、`minimaxcode/DeepSeek-Flash`；也可用统一可读名（如 `DeepSeek-V4.1-Flash-1214`、`DeepSeek-V4.1-Flash`、`ds1214`）请求置顶行。`listModels()` 不再把宿主目录整表铺出来，只展示 `autoModels` 精选表里真实存在的 3 个。

## 安装

要求：已安装并能运行 DeepSeek Harness（DSH）桌面版/profile，已登录对应的桌面 App 或连接器。需要 Node.js `^22.19.0 || >=24.0.0`。

```powershell
# 克隆到任意目录（示例）
git clone https://github.com/kirigayakazima/dsh-egg.git
cd dsh-egg

# 安装进 DSH desktop profile（file: 依赖会复制进 node_modules）
pnpm add "file:$PWD" --dir "$HOME/.dsh/profiles/desktop"

# 确认 profile 的 package.json 里 dsh.profile.bundles / dependencies 含 dsh-egg
# 然后完全退出 DSH（托盘右键退出）再启动
```

升级已安装副本：`pnpm add "file:$PWD" --dir "$HOME/.dsh/profiles/desktop"` 重新复制，或只把改动的 `lib/*.js` 复制到 profile 的 `node_modules/dsh-egg/lib/` 后**完整重启 DSH**（不要只依赖 HMR）。

### 依赖

- WorkBuddy / QwenWork / Trae / MiniMax / Qoder 的登录态由各自的 DSH 连接器提供，本插件不重复造登录，也不保存它们的 token。
- `SCNET` 等没有原生适配器的来源可走本机 `dsh-model` 引擎的 OpenAI 兼容端点（默认 `http://127.0.0.1:8317/v1`）。
- `vendor/` 下是开发时参考的第三方连接器原件（`dsh-connect-trae`、`dsh-connect-minimaxcode`，各自保留原 LICENSE），不属于本仓库 MIT 许可的代码。

## 修复工具（Windows）

`repair.bat` 是统一修复入口，后续新修复加在 `scripts/repair/repair-<问题>.mjs` 即可自动用 `repair.bat <问题>` 调用。

```bat
:: 默认修复 WorkBuddy：重扫桌面登录态 → 同步 vault → 只读验证网关（不打印 token）
repair.bat

:: 只检查当前 vault 票据，不重扫
repair.bat workbuddy --check

:: 列出全部可用修复模块
repair.bat list
```

- 默认用 PATH 里的 `node`；可设环境变量 `DSH_NODE_EXE` 指向 DSH 自带的 node.exe。
- 当前模块 `repair-workbuddy.mjs`：用 `WorkBuddyCredentialStore({region:'cn'}).readAll()` 同步最新票据到 `~/.dsh/workbuddy-vault/cn/`，再用只读目录接口验证。成功退出码 0，失败 1，未知模块 2。
- 失败通常意味着上游 refresh token 被吊销或桌面端没登录：打开 WorkBuddy 桌面端完成登录/唤醒后再运行。

## 目录结构

```
dsh-egg/
├─ package.json              # npm 包 dsh-egg；dsh.bundle.patch / dsh.client
├─ cordis.patch.yml          # 向 DSH profile 插入 dsh-egg
├─ repair.bat                # 修复命令统一入口（Windows）
├─ scripts/repair/           # 修复模块（repair-workbuddy.mjs 等）
├─ lib/
│  ├─ index.js               # 宿主入口：注册 LLM adapter provider "egg" + 控制面路由
│  ├─ router.js              # 路由核心：精选目录、置顶聚合、reasoning、失败转移、冷却、统计
│  ├─ config.js              # ~/.dsh-egg/config.json 读写、默认精选表、version 迁移
│  ├─ engine.js              # dsh-model 引擎客户端 + OpenAI SSE → DSH StreamChunk 翻译
│  ├─ routes.js              # /api/dsh-egg/* HTTP 控制面
│  ├─ quota.js               # 各来源剩余额度查询（只读）
│  ├─ client.js              # 设置页「免费鸡蛋」+ 输入框额度读数 UI
├─ test/                     # 不碰真实上游的冒烟测试
└─ vendor/                   # 第三方连接器原件备份（各自许可）
```

## 设置页与 HTTP 控制面

设置 → 免费鸡蛋：查看各来源状态/冷却/精选模型与代表模型、启停、优先级/权重、路由模式、试调用、重置健康、额度刷新。

所有配置写入 `~/.dsh-egg/config.json`（当前 `version: 6`）。v5→v6 迁移会把各内置来源的 `autoModels` 重置为精选表并停用 SCNET；之后用户自己改的顺序会保留。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/dsh-egg/status` | 来源、排序预览、排除原因、最后决策 |
| POST | `/api/dsh-egg/config` | 合并配置 |
| POST | `/api/dsh-egg/source` | `{id, enabled?, priority?, weight?, autoModel?, resetHealth?}` |
| POST | `/api/dsh-egg/route` | `{mode?, maxAttempts?, cooldownMs?, allowPaid?, preferred?, resetHealth?}` |
| POST | `/api/dsh-egg/health-reset` | `{id?}`，不给 id 清全部 |
| POST | `/api/dsh-egg/probe` | `{source?, model?, prompt?, maxTokens?}` 真实调用一次 |
| POST | `/api/dsh-egg/checkin` | 调 dsh-model 守护进程签到 |
| GET | `/api/dsh-egg/engine/models` | dsh-model 引擎模型列表 |
| GET | `/api/dsh-egg/quota` | 各来源剩余额度（60s 缓存）；`?refresh=1` 强制刷新，`?source=<id>` 只查一家 |

路由注册在 DSH 的 `connection.fetch.register` 上，经过 DSH 登录态校验；浏览器端只访问同源 `/api/dsh-egg/*`。额度查询全部在宿主进程内完成，错误信息经 `redact()` 去掉 Bearer/JWT/API key 形状，不写凭据、不刷新 token。

## 测试

```powershell
node test/smoke.mjs          # SSE 翻译、路由、失败转移/冷却、精选展示、reasoning 档位、1M、v6 迁移
node test/quota.mjs          # 各来源额度解析 + QuotaService 缓存
node test/client-smoke.mjs   # 设置页/输入框读数 UI 装载与渲染
node test/routes-quota.mjs   # /api/dsh-egg/quota 路由
```

全部测试用 mock/样例数据，不访问真实上游、不消耗额度。

## 已知限制

- Trae 桌面 SOLO 与 DSH 插件是两个通道：桌面 Agent 能正常使用 `DeepSeek-V4.1-Flash-1214`；插件的 `llm_utils_chat` 路径当前对该 config 返回 4001 或对账号返回 4011，因此 egg 暂不把 Trae 的 `-1214` 列入可用模型。桌面端的模型配置证据：`config_name = deepseek-v4.1-flash-1214`，`solo_agent` / `solo_agent_remote` 两池都有，`reasoning_effort_config.options = [light, high, extra_high]`、默认 `high`，`context_window_tokens.dev=350000 / max=1000000`，`use_remote_service=true`。
- SCNET 的目录里虽有 `DeepSeek-V4.1-Flash-261214` 等名字，但经 dsh-model 引擎它们全是纯文本；且赠送额度实测只覆盖 `SCNet-Max` 与 `GLM-5.3-Flash`，其余 402。故默认停用。
- 第三方通道随时可能调整模型、价格、限额或授权；上游 429/限流属于正常现象，由冷却与失败转移兜底。
- 上游模型的行为与输出由各模型厂家负责；本项目只做本机路由与格式转换，不绕过任何付费或授权。

## License

[MIT](./LICENSE) © 2026 kirigayakazima

`vendor/` 下第三方连接器遵循各自 LICENSE。
