# The account endpoints

The upstream surfaces this plugin reads about the account, as measured on
**2026-11-12** (and re-measured on **2026-11-15** against a subscribed
account) in the **China** region, and **re-measured on 2026-12-03** after the
upstream's second update of that month.

## The membership answer

```
POST https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info
Authorization: Bearer <the desktop app's OAuth token>
Content-Type: application/json
Body: {}
```

The answer is the one place several facts arrive together:

| Field | Meaning |
| --- | --- |
| `op_credit_summary.total_remaining_amount` | the balance, free plus purchased |
| `op_credit_summary.purchased_remaining_amount` | the purchased part |
| `op_credit_summary.free_remaining_amount` | the granted part |
| `has_token_plan` | whether the account holds a plan |
| `token_plan_tier` | the plan's name, e.g. `Go` |
| `token_plan_expires_at` | when the plan ends, in milliseconds |
| `subscription_type` | `mplan` once a plan is held, `none` before |
| `opcredit_balance`, `total_remains_credit` | the older, flat view |

**The flat fields are a legacy view.** On an account that has migrated to the
credit pool they read zero even though credits remain, so the plugin uses
them only when the summary is absent altogether.

**A plan's tier is the upstream's own value.** `token_plan_tier` said `Go`
for the account measured here; another plan would say its own name. Only an
answer without that field falls back to a generic label.

### What the 2026-12-03 answer added

The same answer now says considerably more about the plan and the models:

| Field | Meaning |
| --- | --- |
| `plan_type` | the upstream's numeric kind of plan |
| `will_renewal` | whether the plan renews by itself |
| `can_upgrade` | whether the account may move to another plan |
| `next_plan_name`, `upgrade_action` | what an upgrade would be |
| `is_pro_builder` | whether the account is a pro builder |
| `is_migrated_to_op` | whether the account moved onto the credit pool |
| `op_group_id`, `token_plan_combo_id` | the upstream's own identifiers |
| `pending_credit` | credits granted but not yet usable |
| `purchase_source` | where the plan was bought |
| `daily_login_gift_credit_remaining` | the daily login gift left to claim |
| `model_display` | the access state of each model |
| `managed_model_group_display` | the limited-time activity the account is in |

`model_display` is keyed `<provider>/<model id>`, e.g.

```json
{
  "minimax/MiniMax-M3":       { "access_state": "available" },
  "minimax/MiniMax-M3.1-Flash": { "access_state": "available" },
  "minimax/MiniMax-M4":       { "access_state": "available",
                                "mobile_upgrade_subtitle": "订阅或购买积分后可用" }
}
```

The state is the upstream's own word, and the plugin carries it through
unchanged rather than inventing a vocabulary for it: a state the plugin
guessed at would be wrong the moment upstream adds another one.

`managed_model_group_display` carries the activity, e.g.

```json
{ "activity_subtitle": "闲时 0.5× 消耗",
  "tooltip": "限时活动：每日 23:00 至次日 09:00，语言模型额度消耗减半。" }
```

It is worth showing because it changes what a request costs while it runs.
Note that this is a **membership** field, not a catalog one — see below.


## The plan's limit windows

```
GET https://api.minimax.cn/v1/token_plan/remains
Authorization: Bearer <the open-platform key>
```

**The field names and their meaning changed.** Before a plan was held the
answer carried `current_interval_used_percent` and
`current_weekly_used_percent` as strings (`"19%"`). With a plan it carries
`current_interval_remaining_percent` and `current_weekly_remaining_percent`
as plain numbers (`90`) — the *remaining* share, under a name that says so.

Both shapes are accepted, and what leaves the plugin is always the share
**used**: 92% remaining is 8% used. The window length is taken from the
answer's own edges rather than from the plan's terms, because the terms have
changed before: the measured answer is a five-hour window and a 168-hour one.

A window the upstream marks as unlimited (`current_*_status` of 3) carries no
allowance to be a percentage of, so it produces no window at all.

**An account without a plan gets `2062 no active token plan subscription`**
rather than an answer. That is the difference between "no windows" and "the
read failed", and the plugin tells them apart.

## The credit ledger

```
GET https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=20
```

The answer's `details[]` carry `expire_at_ms` and the remaining amount. The
upstream's lots expire **day by day, spread over thirty-odd days**, so the
plugin's "expiring soon" window is a display choice, not something the
upstream states.

The credit-package summary lives at:

```
GET https://www.minimaxi.com/backend/account/token_plan_credit?business=Agent&device_platform=desktop
```

whose answer carries `total_credits`, `used_credits`, `remaining_credits`,
`credit_packages_details[]` and the `balance_breakdown` buckets.

## The reset cards

```
GET https://www.minimaxi.com/backend/account/reset_card/list?page=1&size=20
```

A **reset card** is what lets an account whose window is spent start a fresh
one. The desktop app offers it as "Reset Now" once the subscription's
allowance is exhausted — its own copy says "Reset appears only for an
exhausted subscription" — and it keeps the cards it owns in the same store it
reads the plan from.

The endpoint lives on the open-platform host and takes the **OAuth bearer**
(the open platform's own plan key answers `1004 not login` here). The query is
the one the app sends: a page and a size. The answer is
`{"cards": [...], "total": 3}` and a card carries:

| Field | Meaning |
| --- | --- |
| `card_id` | the card's own id |
| `expire_time` | when the card stops being usable (ms since the epoch) |
| `create_time` | when it was issued |
| `source_type` | where it came from (`mcode_signin`, `mcode_inner_privilege`, …) |
| `extra` | the upstream's own label for the card, e.g. `M4发布` |
| `out_biz_no` | the upstream's own business number for it |

Measured on 2026-12-05, the account this repository was developed against
held three cards: a sign-in card, an "M4发布" privilege card and a
`m4onlinetest1111` card, expiring on 2026-12-11 and 2026-12-12 (China time —
the upstream sends milliseconds since the epoch, and the plugin shows the
local date).

The app's own rules, read out of the 3.1.23 bundle:

- a card whose `expire_time` has passed is dropped (`expire_time > now`);
- the card list is paged, and the app reads up to 50 pages of 20; the plugin
  reads up to five pages and stops as soon as the upstream's own `total` has
  been read, so an account with a hundred cards does not cost a hundred
  requests;
- **using** a card is `POST /backend/account/reset_card/use` with a body of
  `{source_type, out_biz_no}` — both halves, never the `card_id` alone, and
  the field names are snake_case. Measured 2026-12-06: a card upstream no
  longer knows answers `{"outcome": "NOT_FOUND", "card_id": "0",
  "base_resp": {"status_code": 0, "status_msg": "success"}}` — a business
  refusal inside an HTTP 200 with a zero `base_resp`, so the `outcome` is the
  only thing that says whether the card was spent. An empty body answers
  `base_resp.status_code: 2013 invalid params`. The plugin spends one only
  after two presses, and only the card the person picked;
- **granting** is reported by `GET /backend/account/reset_card/flows?page&size&create_time`,
  whose entries carry `event_type` (`GRANT` / `USE`), `card_id`,
  `create_time` and `source_type`. The app uses the `GRANT` entries to notice
  a card it has not shown yet; the plugin shows every card it holds instead of
  keeping a "already seen" list of its own.

How the plugin names a card: by upstream's `extra` when it sends one ("M4发布"
is the label on the M4 launch card), otherwise by the `source_type` it came
from (`mcode_signin`, `m4onlinetest1111`) — upstream's own word either way, so
a card is never shown as an empty row. A read that fails is reported as a
failed read (`status.resetCardsError`), not as an account without cards.

## The usage profile

```
GET https://www.minimaxi.com/backend/account/token_plan/usage_summary?token_type=5&heatmap_days=365&business=Agent&device_platform=desktop
```

The answer carries `total_days`, `total_token_consumed`, `usage_ranking_percent`,
`most_active_day`, `active_days`, `current_consecutive_days`, and per-day
`date_model_usage[]` with a per-model breakdown (including
`cache_hit_percent`).

## Spending preferences

The allowance and the credits are two purses, and upstream decides which one
pays. Measured 2026-12-06 against MiniMax Code 3.1.24 and the China gateway:

```
GET https://www.minimaxi.com/backend/account/token_plan_credit?business=Agent&device_platform=desktop
Authorization: Bearer <OAuth access token>

{
  "api_key": "sk-cp-…",
  "total_credits": 0,
  "used_credits": 0,
  "remaining_credits": 0,
  "balance_breakdown": { "total_balance": 0, "buckets": [] },
  "token_plan_credit_fallback_enabled": false,
  "enable_credit_first_for_high_cost": false,
  "base_resp": { "status_code": 0, "status_msg": "success" }
}
```

One document carries three facts the plugin needs: the open-platform key the
quota windows are read with, and the two spending flags. It is therefore read
once and cached for five minutes, and the cache is dropped the moment a write
succeeds — reading it twice would be slower and could straddle two states.

| Flag | Upstream's own wording | What it does |
| --- | --- | --- |
| `token_plan_credit_fallback_enabled` | 「额度达限后使用积分」 / "use credits once the allowance is reached" | when **off** (the default), a spent allowance refuses model calls even though credits remain |
| `enable_credit_first_for_high_cost` | 「图片&视频生成优先消耗付费积分」 / "paid credits first for image and video" | routes image and video spending to paid credits first; upstream refuses it while the fallback flag is off |

Both are written with a `PUT` on a path of their own, and the answer echoes
the field back:

```
PUT https://www.minimaxi.com/backend/account/token_plan_credit/fallback
{ "enabled": true }
→ { "token_plan_credit_fallback_enabled": true, "base_resp": { "status_code": 0, "status_msg": "success" } }

PUT https://www.minimaxi.com/backend/account/token_plan_credit/credit_first_for_high_cost
{ "enabled": true }
→ { "enable_credit_first_for_high_cost": true, "base_resp": { … } }
```

What the measurements showed:

- **Off is a hard wall, not a preference.** With `token_plan_credit_fallback_enabled: false`,
  `POST https://agent.minimax.cn/mavis/api/v1/llm/v1/messages` for
  `MiniMax-M3.1-Flash` answered `HTTP 429` with
  `当前已达到 Token Plan 用量上限。为避免调用中断，请升级 Token Plan 套餐，或购买积分补充用量并开启积分自动消耗。 (2067)`.
  The same request answered `200` once the flag was turned on. The account,
  the token and the request were identical — only the flag moved.
- **A refusal arrives as HTTP 200.** A body with the wrong type
  (`{"enabled": "yes"}`) answers `200` with `base_resp.status_code: 2013`.
  The plugin reads the body, so a refused write never looks like a switch that
  moved.
- **The order itself is not settable.** Upstream's own copy is
  「消耗顺序：{{plan}} > 积分。达到订阅额度上限后，超出用量将按到期时间扣除积分」
  — the allowance is always spent first. The model gateway's headers
  (`X-Mavis-Session-Id`, `X-Mavis-Agent-Id`, `X-Mavis-Turn-Id`,
  `X-Mavis-Turn-Phase`, `X-Mavis-Timezone-Offset`) carry no priority field,
  so there is nothing for a client to send.
- **There is no client-side implementation to find.** Searching all 28,063
  files of the 3.1.24 asar for `自动消耗` finds one hit (a comment in
  `@mavis/shared/dist/llm-error-classifier.js`); `auto_consume`,
  `autoConsume`, `credit_auto`, `creditAuto`, `quotaPriority`,
  `creditPriority`, `useCreditFirst` and `credits_first` find none. The flag
  is an account setting the server enforces; the app only calls the two
  `PUT`s.
- **Free credits have a scope.** Upstream's notice is
  「免费积分（如签到奖励）不可用于{{models}}」 — turning the fallback on does
  not make every credit spendable, and the plugin does not pretend to know
  which models it means.
- **The flag is per account, not per device.** It lives on the account, so
  changing it here changes what the desktop app, the web and the mobile
  clients do as well.

## What the catalog does not carry

**No promotion-shaped fields in the catalog.** A search of the whole catalog
answer for `modelPromotions`, `promotions`, `activities`, `discount` and
`free_trial` found nothing — and still finds nothing. The activity the
upstream publishes lives in the *membership* answer instead
(`managed_model_group_display`, see above), and the plugin draws its badge
from there. A badge drawn from the catalog would have to be invented, and an
invented badge is worse than no badge.

**No price fields.** The model catalog carries the models and their limits,
but nothing about what a request costs, so the plugin cannot say what a
title request or a long turn spent.

## The model catalog

```
GET https://agent.minimax.cn/mavis/api/v1/models
Authorization: Bearer <the desktop app's OAuth token>
```

The answer carries `providers[].config.models`, each with `name`,
`attachment`, `reasoning`, `limit.context`, `limit.output` and `modalities`.

On **2026-12-03** it carried **three** models — `MiniMax-M4`,
`MiniMax-M3.1-Flash` and `MiniMax-M3` — each with a 128,000-token output limit.
The **default** context is not the same for all three: `M3` and `M3.1-Flash`
report 512,000, while `M4` reports **400,000** and offers
`context_window_options` of `[400000, 1000000]`. The plugin serves the largest
window upstream offers, so all three are published at 1,000,000.

Since **2026-12-04** the plugin asks for the catalog the way the desktop app
does — `?region=<region>&buildEnv=prod` — so an answer upstream ever serves per
environment is the answer this plugin gets. With and without the parameters the
answer was byte-identical on that day, so nothing changes today.

### What the 2026-12-03 catalog added

The catalog now describes each model in considerably more detail.

| Field | Meaning |
| --- | --- |
| `config.model_order` | the order upstream wants the models in |
| `config.whitelist` | the models upstream serves |
| `ttlSeconds` | how long the answer may be kept (300) |
| `version` | the catalog's own version (`1.0`) |
| `model.context_window_options` | every window the gateway accepts |
| `model.context_window_option_hints` | a hint per window, e.g. `higher_usage` |
| `model.thinking_config.mode` | `switchable`, `forced_on`, `forced_off` or `hidden` |
| `model.thinking_config.default_value` | whether reasoning is on by default |
| `model.variants` | the thinking forms the desktop app offers |
| `model.effort_options` | the reasoning effort levels the model serves |
| `model.default_effort` | the effort used when the client names none |
| `model.capabilities` | the attachment and body limits the model enforces |
| `model.advisor_recommended` | whether upstream recommends the model |
| `model.hint` | upstream's own free-text hint for the model |
| `model.enabled` | `false` withholds the model from the picker |
| `model.options.reasoningSummary` | how reasoning is summarised in the answer |

`config.model_order` read `MiniMax-M4, MiniMax-M3.1-Flash, MiniMax-M3` on that
day — the recommended model first — while the models themselves were keyed in
a different order. The plugin now follows upstream's order rather than the
order the models happen to be keyed in.

### What the 3.1.23 app reads that the plugin did not (2026-12-04)

Read out of the 3.1.23 bundle (`official-model-config-sync`,
`model-availability`, `model-ref`), and mirrored in `src/catalog.ts`:

- **Two spellings per field.** `context_window_options` / `contextWindowOptions`,
  `context_window_option_hints` / `contextWindowOptionHints`,
  `advisor_recommended` / `advisorRecommended`, `effort_options` /
  `thinking.effortOptions`, `default_effort` / `thinking.defaultEffort`, and
  `thinking_config.default_value` / `thinking_config.defaultValue`. When both
  spellings are present and disagree, the app rejects the field outright — so
  the plugin rejects it too rather than picking one.
- **A model upstream marks `enabled: false` is withheld.** `model-availability`
  filters on exactly that field, and `model_order` applies only to the models
  that survive the filter.
- **Two more thinking modes.** `forced_off` (reasoning must stay off; the app's
  resolver answers `invalid parameter` for an enabled request) and `hidden` (no
  thinking control is offered at all, and reasoning follows the model's own
  `reasoning` flag at upstream's default effort). Reading either as "reasoning
  is mandatory" was wrong in opposite directions.
- **Validation that rejects a block rather than half-reading it.** An effort
  list must be unique non-empty names, and a rejected list takes
  `default_effort` with it; a default effort must be one of the declared
  levels; a window hint must name a window the model actually offers and carry
  the value `higher_usage`; a variant marked `disabled: true` is not a form the
  request may name.
- **Two more capability fields.** `max_images_per_request` (a per-request image
  ceiling, separate from `max_attachments_count`) and
  `support_json_object_output`.

`options.reasoningSummary` is read and reported in the status document, but
**neither applied nor shown**: pi-ai carries the equivalent on a per-request
option (`thinkingDisplay`) that the plugin's provider profile does not reach, so
sending nothing is honest and sending a guess would not be.


### The thinking forms

`variants` lists the forms the desktop app offers, e.g.

```json
{ "none-thinking": { "thinking": { "type": "disabled" } },
  "thinking":      { "thinking": { "type": "adaptive" } } }
```

**The list is not the authority on whether reasoning may be turned off.**
`M3.1-Flash` and `M4` list `none-thinking` even though the gateway refuses
it — measured on 2026-12-03:

```
thinking={"type":"disabled"} on MiniMax-M3         -> 200
thinking={"type":"disabled"} on MiniMax-M3.1-Flash -> 400
    invalid params, model "MiniMax-M3.1-Flash" requires adaptive thinking;
    thinking.type="disabled" (including reasoning.effort=none) is not allowed (2013)
thinking={"type":"disabled"} on MiniMax-M4         -> 400 (same wording)
```

`thinking_config.mode` is the field that states the rule — `switchable` for
`M3`, `forced_on` for the other two — so that is what the plugin follows. The
app also accepts `forced_off` and `hidden` there since 3.1.23; neither appears
in the live catalog yet, and the plugin handles both (see above).

The **adaptive** form is the one that matters for the effort levels, and it
works on all three models:

```
thinking={"type":"adaptive"}                          -> 200
thinking={"type":"adaptive","display":"summarized"}    -> 200
thinking={"type":"adaptive"} + output_config={"effort":"high"} -> 200
thinking={"type":"adaptive"} + output_config={"effort":"bogus"} -> 200
```

`output_config.effort` is where pi-ai carries a reasoning level when
`compat.forceAdaptiveThinking` is set, and the gateway accepts the field
even for a level it does not know. The levels themselves were measured to
change how much the model thinks: the same question produced 34–52 reasoning
tokens across `low`, `medium`, `high`, `xhigh` and `max`.

`effort_options` reads `["default", "low", "medium", "high", "xhigh", "max"]`
for `M3.1-Flash` and `M4`. `M3` declares no effort levels at all, and the
plugin invents none for it.

### The capability limits

`capabilities` states what the model enforces:

| Field | `M3` | `M3.1-Flash` / `M4` |
| --- | --- | --- |
| `max_attachments_count` | 9 | 4 |
| `max_image_bytes_inline` | 10 MiB | 10 MiB |
| `max_video_bytes_inline` | 50 MiB | 50 MiB |
| `max_request_body_bytes` | 64 MiB | 64 MiB |
| `support_files_api` | true | true |
| `files_api_upload_endpoint` | `/v1/files/upload` | `/v1/files/upload` |

These are the model's limits, and are separate from the plugin's own
transport budget (20MiB of base64, a 2048px pixel budget, 1MiB per inline
image). The smaller of the two is what a request may use.

The 3.1.23 app's **built-in** catalog adds `max_images_per_request: 20` to
these models, and reads `support_json_object_output` when the live answer
declares it; the live endpoint declared neither on 2026-12-04, so the plugin
reads both and shows what it finds rather than assuming the built-in numbers.

