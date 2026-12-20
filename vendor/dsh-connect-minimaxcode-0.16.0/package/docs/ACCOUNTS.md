# Accounts beside the primary one

The plugin has always had one sign-in: the desktop app's login, or the
plugin's own OAuth credential from a device-code sign-in, kept in
`.minimaxcode-auth.json`. This note describes the optional pool that sits
beside it: a few more accounts, each with its own credential and its own
daily check-in, selected by hand.

**Auto rotation is not part of this.** The plugin never switches accounts on
its own. A switch is always a click, and the selection is stored in the
accounts file.

## What a single-account installation sees

Nothing changes. The primary credential file keeps its format and its path,
the resolution chain (plugin credential, then desktop app's login, then the
legacy token) is the same, and the status document keeps every field it had.
The accounts file is only created when the person adds an account. The status
document carries an `accounts` list (one entry: `default`) for the page to
draw; a pool of one draws no risk notice.

## Storage

`.minimaxcode-accounts.json`, under the Harness home beside the other plugin
files, readable by its owner only:

```json
{
  "schemaVersion": 1,
  "activeId": "acct_1a2b3c4d",
  "accounts": [
    {
      "id": "acct_1a2b3c4d",
      "addedAtMs": 1797469500000,
      "credential": { "schemaVersion": 1, "clientId": "mcode-public", "scopes": ["agent.default"], "audience": "agent-backend", "accessToken": "mmoat_...", "refreshToken": "mmort_...", "expiresAtMs": 1797473100000 },
      "needsLogin": false
    }
  ]
}
```

- `id` is opaque (`acct_` plus random hex) and never derived from a token.
  `default` is reserved: it names the primary account (the single credential
  file, or the desktop app's login), which is never stored in this file.
- `activeId` names the account requests use. Absent or `default` means the
  primary account; an id that is no longer in `accounts` also means the
  primary account.
- `needsLogin` is set when the server refused an extra account's credential.
  The entry stays in the file so the page can say which account needs a new
  sign-in, and the selection falls back to the primary account when the
  refused account was the selected one. Other accounts are untouched. The
  primary account keeps its old refusal behaviour: its single credential file
  is deleted and a sign-in is asked for, and its row in the list reports
  `needsLogin` as well.
- An entry that is not a whole account (no id, the reserved id, no valid
  credential) is dropped on read; a file that is not JSON reads as empty.
- Refreshes are serialised per account: two concurrent resolutions of the
  same account share one refresh request, so a rotating refresh token is
  never sent twice. Different accounts refresh independently.

## Adding and switching

- **Add** starts the same device-code flow the plugin's own sign-in uses
  (`startDeviceLogin` / `pollDeviceLogin`). The pending session lives in the
  plugin state as `accountLogin`, separate from the primary `deviceLogin`.
  On success the new credential is appended to the accounts file and the
  selection stays where it was — the new account is used only after the
  person switches to it.
- **Switch** (`switchAccount`) writes `activeId`, drops the cached views of
  the previous account, and lets the next read resolve the new one. The
  model gateway, the account endpoints (balance, plan, reset cards, spending
  preferences), the advisor mount and the check-in all follow the selected
  account.
- **Remove** (`account-remove`) deletes an extra account; the primary
  account cannot be removed this way. Removing the selected account hands the
  selection back to the primary account.

## Per-account check-in

Daily check-in is read and claimed per account with that account's own
credential:

- panels, last claim results and errors are kept per account;
- `POST .../signin/claim` is made once per account per local day, recorded
  in `PluginState.claims[accountId]`; the primary account also keeps the old
  top-level `lastClaimDay` / `lastClaimAtMs` / `lastClaimPoints` fields so a
  state file from before the pool still reads the same way;
- `claim` without `accountId` claims for the selected account; with
  `accountId` it claims for that account alone, so a failed account can be
  retried on its own;
- with automatic check-in on, every signed-in account is claimed once a day.

## What this phase does not do

- **No automatic rotation.** Only manual switching exists; the plugin never
  changes the selection on its own.
- **Remaining credits are shown for the selected account only.** The balance,
  plan, reset cards and usage boxes describe the selected account; the account
  list shows each account's sign-in state and check-in state, not its balance.
- **No rename.** An unlabelled extra account is named by its position in the
  list (`账号 2`, `账号 3`, …); removing an earlier account renumbers the
  ones after it.
- **No real upstream traffic was exercised by the test suite.** The cases stub
  `fetch`; whether the authorization server allows several grants for the
  same `client_id` is expected (tokens are account-scoped) but has not been
  verified against the live server here.

## Risk notice

The page shows this notice whenever the pool is in use (more than one account,
or an add-account login waiting):

> 风险提示：请仅添加你本人合法拥有的账号。通过多个账号轮流使用来绕过单账号的每日免费额度或限流，可能违反 MiniMax 的使用条款，并导致账号被限制或封禁，后果由你自行承担。本插件不会自动切换账号，切换账号需要你手动操作。

The English wording is in `src/client.ts` beside it.
