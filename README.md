# @argszero/dsh-im-workspace-attach

Attaches a session to the workspace whose directory matches the session header's `cwd`, so IM dispatcher sessions stop showing up as Ungrouped.

Answers discussion [#16337](https://github.com/deepseek-ai/deepseek-harness/discussions/16337).

## What goes wrong

`dsh-im` creates its sessions with the dispatcher's `cwd` (`packages/experimental/im/src/hosting.ts` calls `ctx.agents.create({ meta: { cwd } })` or `ctx.agents.resume`), but nothing on that path calls `workspace.attachSession(id)`. The workspace registry only groups a session when `attachSession` is called, so an IM session whose `dispatch.cwd` is a registered workspace stays Ungrouped. The schedule runtime already does the attach (`packages/schedule/schedule/src/runtime.ts`, `joinWorkspace`); the IM path does not.

## Install

Not published to npm yet. Install from GitHub:

```sh
dsh plugin --profile <profile> add github:argszero/dsh-im-workspace-attach#v0.1.0
```

The package ships `cordis.patch.yml`, which inserts one row:

```yaml
- insert:
    - id: im-workspace-attach
      name: '@argszero/dsh-im-workspace-attach'
```

## What it does

On mount it subscribes to `session/created`. For each session it reads `session.header`, then:

1. Skips a session whose `origin` is in `skipOrigins` (`subagent` and `side` by default — those are hidden from the sidebar anyway).
2. Skips a session with no string `cwd`.
3. Skips a session id listed in `workspaceRegistry.archivedSessionIds`.
4. Resolves `cwd` through `workspaceRegistry.resolveByPath(cwd)` — the same realpath-normalizing lookup the workspace UI uses.
5. Does nothing when the path is not a registered workspace, or the session is already in `workspace.sessionIds`.
6. Calls `workspace.attachSession(id)` and logs the result.

With `sweepLive: true` (the default) it also considers the sessions already live in `ctx.get('sessions').list()` at mount time, which covers sessions that existed before the plugin was added to the profile.

The listener never throws synchronously: `session/created` treats a synchronous throw as a veto of session creation. Every failure is caught, counted and logged through `ctx.logger.warn`.

## What it changes, and what it leaves alone

| Session | Result |
|---|---|
| IM session, `cwd` is a registered workspace | attached to that workspace |
| IM session, `cwd` is not a registered workspace | left alone (counted as `unregistered`) |
| Session with `origin: 'subagent'` or `'side'` | skipped without touching the registry |
| Session with `origin: 'rewind'` | attached like an ordinary session |
| Session already in the workspace | left alone (counted as `alreadyMember`) |
| Archived session | skipped |
| Session without `cwd` | skipped |
| Anything the registry or `attachSession` rejects | counted as `failed`, warned, never propagated |

It does not touch session files, does not change the session header, and does not filter or hide any session.

## Configuration

```yaml
- insert:
    - id: im-workspace-attach
      name: '@argszero/dsh-im-workspace-attach'
      config:
        mode: attach        # attach | observe | off
        log: true           # log each attach through ctx.logger.info
        skipOrigins: [subagent, side]
        sweepLive: true     # also consider sessions already live at mount
```

| Setting | Default | Meaning |
|---|---|---|
| `mode` | `attach` | `attach` attaches; `observe` counts and logs what would be attached without calling `attachSession`; `off` registers nothing |
| `log` | `true` | whether each attach or would-attach is reported through `ctx.logger.info`; failures are always warned |
| `skipOrigins` | `['subagent', 'side']` | session header `origin` values not to attach |
| `sweepLive` | `true` | consider sessions already live in the session store when the plugin mounts |

An unknown setting, a bad `mode`, a non-boolean `log`/`sweepLive`, or a `skipOrigins` that is not an array of non-empty strings throws a `TypeError` prefixed `im-workspace-attach:` at mount.

## Why the seam is `session/created`

The session is already in the session store when `session/created` fires (the agent loop calls `sessions.enter(session)` before `sessions.announce(session)`), so `workspace.attachSession(id)` can read the live session's header and validate its cwd. The schedule runtime calls `attachSession` directly because it owns the session it created; a plugin does not own the IM dispatcher, so listening to the event is the way in. Attaching twice is harmless: `attachSession` is a no-op when the session is already in the workspace record.

## Boundary

This is a plugin-layer mitigation, not a core fix. The core fix — `dsh-im` calling `attachSession()` itself, or workspace membership derived from the session header's `cwd` — belongs upstream in `deepseek-ai/deepseek-harness`.

## License

MIT
