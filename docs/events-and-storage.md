# Events, settings, and storage

[Installation and quick start](../README.md) · [中文](events-and-storage.zh.md)

## Features

### Eight independent events (main agent)

Each event type has its **own sound and its own volume** (0–100%):

| Event | Detection (DSH 0.3.0-rc.2 client surface) | Default sound |
|---|---|---|
| Turn end | retained session `turn/end` with `reason.kind === 'completed'`; other sessions via list-row `running` true → false | Finished |
| Queued follow-up | same, and the agent's `inbox` projection still holds **human** input (`next-turn` / `next-step`) | Queued follow-up |
| User stop | `turn/end` with `reason.kind === 'aborted'` (`user` / `parent` / `disposed` / `legacy`) | Mute |
| Approval request | `uiSession.pendingInteractions` `pendingInteraction.kind === 'approval'` | Attention |
| User question | `pendingInteraction.kind === 'question'` | Attention |
| Plan review | `pendingInteraction.kind === 'plan-review'` | Attention |
| Goal blocked | list-row goal projection `phase` entering `blocked` | Attention |
| Failure | `turn/end` `error` / `interrupted` / `aborted(hook)`; `api-session/error` | Failure |

- **Completion** respects the “quiet current session” option (current session derived from
  the list row `retainedBy.mainView`); **attention** events (approval / question / plan-review /
  goal-blocked / failure) always ring.
- **Queued follow-up** separates a turn boundary from real completion: when a `completed`
  turn still has human input in the `inbox` projection, the Host immediately opens the next
  turn (`if (!this.inbox.hasPending) return false` in `agent-loop`), so the completion sound
  is replaced by the dedicated queued sound (`queuedSound` / `queuedVolume`, Queued follow-up by
  default). Only human input counts (`source.kind === 'user'`); goal continuations and
  subagent back-fills do not. Other end reasons are untouched, so failures and user stops
  keep their own sounds. The queue is tracked from `agent/inbox/spliced` events (the same
  ordered log as `turn/end`), seeded by the `inbox` entry of `Session.projections`.
- **User stop** no longer borrows the failure sound: it is its own event, silent by default,
  with its own sound/volume if you want an audible acknowledgement. `blocked` / `max-tokens` /
  `forked` stay silent. Internal `parent` / `disposed` cancellations use the configurable stop sound, which is silent by default.
- Pending human interactions come from `uiSession.pendingInteractions`; a request `key` defines
  “new request”, so refresh recovery and reconnect replay of the same pending request stay
  quiet while the next request rings as usual.
- The turn-end reason is only available for **retained (open) sessions**
  (`SessionBinding.eventSource` `turn/end`); a background session that is not open exposes
  only `running`, so it is treated as completed. DSH 0.3.0-rc.2 exposes no global session event stream.
- `session/jobs` frames no longer exist: one-shot subagent tasks now reach the subagent
  channel through their child session's `running` / `turn/end`.
- **Multiple tabs** coordinate through BroadcastChannel. With a peer present, a list-only tab waits up to 500 ms for a retained tab to classify the turn. Matching requests use a 40 ms tie-break. Disabling the plugin cancels pending playback. A single tab needs no tie-break.

### Master volume

A **master volume** slider sits at the top of the settings panel, directly below the master
switch and above the 主 Agent / 子代理 tabs. It multiplies each event's own volume
(`effective = masterVolume × <event>Volume`), so per-event balances are preserved while one
control scales everything: main-agent events, subagent events, and the preview played when a
sound option is clicked. It defaults to 100%, so existing configurations sound the same until
it is moved; 0% silences every sound. Turning the master switch off dims the row and disables
the slider together with the event rows.

### Separate subagent channel

Subagent-originated events are detected and routed independently from the main agent:

- **Subagent sessions** — events whose session row is explicitly marked
  `origin: 'subagent'`, including child-session turn ends, user stops, approvals,
  questions, plan reviews, goal projections, and failures. A parent ID alone records
  lineage, not delegation: ordinary forked sessions stay on the main-agent channel,
  unaffected by the subagent mute or ignore settings.

The settings panel adds a **子代理事件 / Subagent Events** section with seven rows (same sound
sources and per-row volume as the main events) plus an **ignore all subagent events** switch.
Both tabs share the master volume above them. All seven subagent sounds default to **mute** and can be set independently. Main-agent events are unchanged.

### Sound sources

Each event picks one sound from a **Radio.Button group** in the settings panel:

- **Bundled recordings** — Finished, Queued follow-up, Attention and Failure. Existing selections and imported files are preserved.
- **Built-in synthesized sounds** — Ding / Chime / Bell / Complete / Success, generated live
  with Web Audio, no audio files required.
- **Mute** — silence that event.
- **Local file** — choose any MP3/WAV/etc. file; a **file picker appears below the event row**
  once selected. Uploaded files are stored in IndexedDB (`dsh-sound-audio`), immune to the
  localStorage quota.

### Settings panel (Plugins → My plugins → Notification Sounds → Settings)

The master switch, the master volume slider, and config export/import stay visible; a
**主 Agent / 子代理** tab bar switches the panel between the eight main event rows and the
subagent panel (its own seven rows plus the 「忽略子代理事件」/ ignore-all-subagent-events
switch). Each event row has a volume slider on the title row and a Radio.Group of
Radio.Button options below — click to select and play; a local-file row with a choose/replace
button appears when 本地文件 is selected.

## Configuration storage

- The browser half persists its configuration in **localStorage** (key
  `dsh-sound:config`), sanitizing every read and filling defaults. Uploaded
  local music files are stored in **IndexedDB** (`dsh-sound-audio`) instead —
  no localStorage quota limits.
- Config keys: `enabled`, `quietCurrent`, `ignoreSubagent`, `masterVolume` (0–1, default 1;
  multiplies every event volume on both channels), and eight main sound + eight main volume
  fields — `completionSound` / `queuedSound` / `stoppedSound` / `approvalSound` /
  `questionSound` / `planReviewSound` / `goalBlockedSound` / `failureSound` (builtin key,
  `none`, `local`, `data:` URL, or `audio:<id>`) and `completionVolume` … `failureVolume`
  (0–1, including `queuedVolume`) — plus the matching `subagentCompletionSound` …
  `subagentFailureSound` / `subagentCompletionVolume` … `subagentFailureVolume` pairs for
  the subagent channel (seven events, all default to `none`; there is no
  `subagentQueued*`). `localFiles` keeps the last chosen local file per
  event (`completion`, … and `subagent-completion`, …) so switching to a built-in sound and
  back does not drop it.
- **Migration**: 0.2.0 configs get `defaultSound` → `completionSound`; 0.4.x configs missing
  the `stoppedSound` / `stoppedVolume` fields pick up their defaults (user stop = mute); configs
  from before the master volume get `masterVolume: 1`. Voice/TTS values degrade to the per-event
  default, and `attentionSound` / `workspaces` / `debounceMs` / voice settings are dropped. The
  0.2.0 global `volume` stays dropped and is not reused: `masterVolume` is a new key, so an old
  stored `volume: 0.5` does not suddenly halve every sound.
- **Export / import**: the settings panel downloads the full config as JSON
  (IndexedDB audio references are inlined as data URLs) and restores it from a
  JSON file — moving browsers or machines does not require reconfiguration.
- The host half exports its `Config` schema for Loader discovery. Browser sound
  preferences remain in localStorage; no settings-service registration is needed.

## Compatibility & capability disclosure

**Compatibility**

- Node.js `^24.22.3 || >=26.13.1`; package compatibility declarations remain in `package.json`.
- Verified with DSH 0.3.0-rc.2 through source review and automated checks. Desktop testing is pending.

**Dependencies**

- Host half: `@deepseek-ai/schemastery` (settings schema) plus the peer
  `@deepseek-ai/cordis`. No other runtime dependencies.
- Client half: React is provided by the host application through the client module table;
  the package ships no copies of it. The client half only consumes host-exposed services
  (`sessions` / `locale` / `slots`, plus optional `uiSession` / `remote`).

**Capabilities and permissions**

- Local files: the settings panel opens the browser's own file picker for an audio
  file the user selects; the audio is stored in IndexedDB (`dsh-sound-audio`). There is
  no filesystem access outside the browser sandbox and no automatic file scanning.
- Storage: configuration lives in `localStorage` (`dsh-sound:config`), audio files in
  IndexedDB.
- No network requests, no external services, no shell or command execution, no
  credentials, no native artifacts, and no install lifecycle scripts
  (`preinstall` / `install` / `postinstall` / `prepare` are absent).

**Failure bounds**

- Playback failures (browser autoplay policy, unsupported audio) stay silent; the UI
  keeps working. An effective volume of 0 schedules no audio nodes at all.
- Unavailable IndexedDB/localStorage degrades to in-memory configuration; unreadable
  audio references are ignored.
- Unavailable or unparseable event streams degrade to session-snapshot diffing;
  malformed frames are ignored without crashing.
- Every configuration read is sanitized against the known field set and defaults.
