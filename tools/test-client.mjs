// Client-half behavioral test for dsh-sound (run with: node tools/test-client.mjs)
// Models the DSH 0.3.0-rc.1 client event surface:
//   - ctx.sessions.list (running / retainedBy / projectionValues / subagent rows)
//   - ctx.uiSession.pendingInteractions (pendingInteraction: approval | question | plan-review)
//   - ctx.sessions.binding(id).eventSource (live turn/end reason)
//   - ctx.remote.$on('api-session/error')
// Audio is observed through a fake AudioContext (oscillator frequency capture);
// the settings UI is rendered through a minimal fake React.
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

let failures = 0
const ok = (cond, label) => {
  if (cond) console.log('PASS', label)
  else { failures++; console.log('FAIL', label) }
}

// builtin first-fundamental frequencies (ding/chime/bell/complete/success)
const FREQ = { ding: 698.46, chime: 880, bell: 493.88, complete: 523.25, success: 783.99 }

/** One SessionBinding.eventSource double: snapshot + change delta, like MutableSessionEventSource. */
function createEventSource() {
  let snapshot = { entries: [], hasMore: false, revision: 0, change: { kind: 'replace', entries: [] } }
  const listeners = new Set()
  const notify = () => { for (const listener of [...listeners]) listener() }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    append(event) {
      const entry = { type: 'event', event }
      snapshot = {
        entries: [...snapshot.entries, entry],
        hasMore: snapshot.hasMore,
        revision: snapshot.revision + 1,
        change: { kind: 'append', entries: [entry] },
      }
      notify()
    },
    load(events, kind) {
      const entries = events.map((event) => ({ type: 'event', event }))
      snapshot = { entries, hasMore: false, revision: snapshot.revision + 1, change: { kind: kind || 'replace', entries } }
      notify()
    },
  }
}

const turnEnd = (seq, reason) => ({ type: 'turn/end', seq, time: seq, data: { turn: 1, reason } })
const completed = { kind: 'completed' }
const failed = { kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } }
const stoppedByUser = { kind: 'aborted', reason: { kind: 'user' } }

/** One agent inbox message: `source.kind` is what separates human input from agent/系统回填. */
const human = (id) => ({ id, role: 'user', content: [{ type: 'text', text: 'queued ' + id }], source: { kind: 'user', rpcId: id } })
const agentNotice = (id) => ({ id, role: 'user', content: [{ type: 'text', text: 'notice ' + id }], source: { kind: 'agent', agentId: 'a1' } })
const inboxState = (nextTurn, nextStep) => ({ 'next-turn': nextTurn || [], 'next-step': nextStep || [] })

/** Host inbox splice semantics (agent/inbox/spliced) over one projection value. */
function applySplice(state, data) {
  const next = { 'next-turn': [...state['next-turn']], 'next-step': [...state['next-step']] }
  const list = next[data.target]
  const start = Math.max(0, Math.min(data.start, list.length))
  const removed = Math.min(data.removedCount || 0, list.length - start)
  list.splice(start, removed, ...(data.inserted || []))
  return next
}

/** One Session.projections double: key-addressed faces over a mutable row map. */
function createProjectionStore(initial) {
  const rows = new Map(Object.entries(initial || {}))
  const channels = new Map()
  const channel = (key) => {
    if (!channels.has(key)) {
      const listeners = new Set()
      channels.set(key, {
        listeners,
        face: {
          getSnapshot: () => rows.get(key),
          subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
        },
      })
    }
    return channels.get(key)
  }
  return {
    faceOf: (key) => channel(key).face,
    set(key, value) {
      rows.set(key, value)
      for (const fn of [...channel(key).listeners]) fn()
    },
  }
}


// Use distinct explicit synth choices for oscillator-level event and gain checks.
function makeEnv(config, options) {
  const tones = {
    completionSound: 'chime', queuedSound: 'ding', failureSound: 'bell',
    approvalSound: 'ding', questionSound: 'ding', goalBlockedSound: 'ding', planReviewSound: 'ding',
    subagentApprovalSound: 'ding', subagentQuestionSound: 'ding', subagentPlanReviewSound: 'ding',
    subagentFailureSound: 'bell', subagentGoalBlockedSound: 'bell',
  }
  if (config && 'defaultSound' in config) delete tones.completionSound
  return makeClient({ ...tones, ...config }, options)
}

function makeClient(seededConfig, options) {
  options = options || {}
  const registered = {}
  let oscCount = 0
  let decodedCount = 0
  const freqs = []
  const gains = []
  const audioPlays = []
  const bufferPlays = []
  const xhrUrls = []
  const timers = []
  const storage = new Map()
  storage.set('dsh-sound:config', JSON.stringify(seededConfig || {}))
  let timerSeq = 0
  const bcInstances = options.bus || new Map()
  const fakeWindow = {
    __ModuleLoader__: { load: (entry) => { registered[entry.id] = entry } },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { if (options.blocked) throw Error('full'); storage.set(k, v) },
    },
    setTimeout: (fn, ms) => {
      const t = { id: ++timerSeq, fn, ms: typeof ms === 'number' ? ms : 0, cleared: false, fired: false }
      timers.push(t)
      return t.id
    },
    clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true },
    BroadcastChannel: options.withBroadcast ? class {
      constructor(name) {
        this.name = name
        if (!bcInstances.has(name)) bcInstances.set(name, [])
        bcInstances.get(name).push(this)
      }
      close() {
        const list = bcInstances.get(this.name)
        list.splice(list.indexOf(this), 1)
      }
      postMessage(data) {
        const list = bcInstances.get(this.name) || []
        for (const other of list) {
          if (other !== this && typeof other.onmessage === 'function') other.onmessage({ data })
        }
      }
    } : undefined,
    AudioContext: options.noAudioContext ? undefined : class {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {} }
      resume() { return Promise.resolve() }
      decodeAudioData(buf, okFn, errFn) { decodedCount++; okFn({ duration: 1 }) }
      createBufferSource() {
        return { buffer: null, connect() {}, start() { bufferPlays.push(this.buffer) } }
      }
      createOscillator() {
        oscCount++
        return {
          type: 'sine',
          frequency: {
            setValueAtTime: (f) => { freqs.push(f) },
            exponentialRampToValueAtTime() {},
          },
          connect() {}, start() {}, stop() {},
        }
      }
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime: (v) => { gains.push(v) } }, connect() {} }
      }
    },
    XMLHttpRequest: class {
      open(method, url) { this.url = url }
      send() {
        xhrUrls.push(this.url)
        this.status = 200
        this.response = new ArrayBuffer(8)
        if (this.onload) this.onload()
      }
    },
    Audio: class {
      constructor(url) { this.url = url }
      play() { audioPlays.push(this.url); return Promise.resolve() }
    },
    FileReader: options.reader || class {},
    indexedDB: options.indexedDB,
  }

  const created = []
  const hookState = []
  let hookCursor = 0
  const react = {
    useId: () => "channels",
    createElement: (type, props, ...children) => {
      const node = { type, props: props || {}, children }
      created.push(node)
      if (typeof type === 'function') return type(Object.assign({}, props, { children }))
      return node
    },
    useState: (v) => {
      const i = hookCursor++
      if (hookState[i] === undefined) hookState[i] = typeof v === 'function' ? v() : v
      return [hookState[i], (nv) => { hookState[i] = typeof nv === 'function' ? nv(hookState[i]) : nv }]
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  }

  const factoryFn = new Function('window', source + '\n')
  factoryFn(fakeWindow)
  const entry = registered['@ai-galaxy/dsh-sound']
  if (!entry) throw new Error('client bundle must register under the package name (@ai-galaxy/dsh-sound)')
  const primitives = {
    Button: 'button',
    Switch: ({checked, label, onChange}) => react.createElement('button', {
      role: 'switch', 'aria-label': label, 'aria-checked': String(checked), onClick: () => onChange(!checked),
    }),
    SegmentedControl: ({options, value, onChange}) => options.map(option => react.createElement('button', {
      role: 'tab', 'aria-selected': String(value === option.value), onClick: () => onChange(option.value),
    }, option.label)),
  }
  const exportsObj = entry.factory(spec => ({ react, '@deepseek-ai/dsh-client-ui-primitives': primitives })[spec])

  // ---- sessions.list double ----
  const row = (extra) => Object.assign(
    { running: false, retainedBy: { mainView: 1 }, blank: false, updatedAt: 0 },
    extra,
  )
  let listSnap = {
    ids: ['s1'],
    byId: { s1: row({ id: 's1' }) },
    phase: 'ready',
    projectionsBySession: {},
  }
  const listSubs = new Set()
  const notifyList = () => { for (const fn of [...listSubs]) fn() }

  // ---- uiSession.pendingInteractions double (Map keyed by session) ----
  const statusMap = new Map()
  const statusSubs = new Set()
  const notifyStatus = () => { for (const fn of [...statusSubs]) fn() }

  // ---- retained bindings + live event windows ----
  const bindings = new Map()

  // ---- forwarded Remote events ----
  const remoteListeners = new Map()
  const uiSession = {
    pendingInteractions: {
      getSnapshot: () => statusMap,
      subscribe: (fn) => { statusSubs.add(fn); return () => statusSubs.delete(fn) },
    },
  }
  const remote = {
    $on: (event, fn) => {
      if (!remoteListeners.has(event)) remoteListeners.set(event, [])
      remoteListeners.get(event).push(fn)
      return () => {
        const list = remoteListeners.get(event) || []
        const index = list.indexOf(fn)
        if (index >= 0) list.splice(index, 1)
      }
    },
  }

  let activeLocale = 'zh'
  const languages = new Map([['zh', { id: 'zh' }], ['en', { id: 'en' }]].concat((seededConfig && seededConfig._localeLanguages) || []))
  const dictionaries = new Map()
  const locale = {
    addLanguage(language) {
      if (languages.has(language.id)) throw new Error('duplicate language: ' + language.id)
      languages.set(language.id, language)
      return () => languages.delete(language.id)
    },
    register(namespace, language, dictionary) {
      dictionaries.set(namespace + '/' + language, dictionary)
      return () => dictionaries.delete(namespace + '/' + language)
    },
    bind(namespace) {
      return (key) => {
        const current = dictionaries.get(namespace + '/' + activeLocale)
        const fallback = dictionaries.get(namespace + '/en')
        return (current && current[key]) || (fallback && fallback[key]) || key
      }
    },
    getLocale: () => ({ locales: Array.from(languages.values()) }),
    getSnapshot: () => ({ active: activeLocale, revision: 0 }),
    subscribe: () => () => {},
  }

  let mountInteractions
  const effectDisposers = []
  const ctx = {
    locale,
    sessions: {
      list: {
        getSnapshot: () => listSnap,
        subscribe: (fn) => { listSubs.add(fn); return () => listSubs.delete(fn) },
      },
      binding: (id) => bindings.get(id),
    },
    inject: (deps, cb) => {
      const sctx = Object.assign({}, ctx)
      for (const dep of deps) {
        if (dep === 'uiSession' && !options.withoutUiSession) sctx.uiSession = uiSession
        else if (dep === 'remote' && !options.withoutRemote) sctx.remote = remote
        else return
      }
      if (deps.includes('uiSession')) {
        mountInteractions = () => {
          let cleanup
          cb({ ...sctx, effect: fn => { cleanup = fn() } })
          if (cleanup) effectDisposers.push(cleanup)
          return cleanup
        }
        if (!options.delayInteractions) mountInteractions()
      } else cb(sctx)
    },
    effect: (fn) => { effectDisposers.push(fn()) },
    slots: {
      inject: (name, cb) => {
        if (name.startsWith('settings.')) throw Error('Unexpected global settings slot: ' + name)
        slotReg = { name, registration: cb() }
      },
      register: (opts, comp) => ({ opts, comp }),
    },
  }
  let slotReg = null

  const renderSection = (preserveHooks) => {
    created.length = 0
    hookCursor = 0
    if (!preserveHooks) hookState.length = 0
    const Section = slotReg && slotReg.registration && slotReg.registration.comp
    if (Section) Section({})
  }

  return {
    exportsObj,
    ctx,
    row,
    // list helpers
    setList(rows) {
      const ids = Array.isArray(rows) ? rows.map((r) => r.id) : Object.keys(rows)
      const byId = Array.isArray(rows) ? Object.fromEntries(rows.map((r) => [r.id, r])) : rows
      listSnap = { ids, byId, phase: 'ready', projectionsBySession: {} }
      notifyList()
    },
    setRunning(id, running) {
      const byId = Object.assign({}, listSnap.byId)
      byId[id] = Object.assign({}, byId[id] || row({ id }), { running })
      listSnap = Object.assign({}, listSnap, { byId })
      notifyList()
    },
    setRetained(id, mainView) {
      const byId = Object.assign({}, listSnap.byId)
      byId[id] = Object.assign({}, byId[id] || row({ id }), { retainedBy: { mainView } })
      listSnap = Object.assign({}, listSnap, { byId })
      notifyList()
    },
    // binding helpers
    bind(id, history, kind, inbox) {
      const eventSource = createEventSource()
      const projections = createProjectionStore(inbox === undefined ? {} : { inbox })
      if (history) eventSource.load(history, kind)
      bindings.set(id, {
        sessionId: id,
        eventSource,
        session: options.withoutProjections ? { sessionId: id } : { sessionId: id, projections },
        projections,
      })
      // Retention updates the list row (retainedBy), exactly like the real controller.
      notifyList()
      return eventSource
    },
    unbind(id) {
      bindings.delete(id)
      notifyList()
    },
    appendTurnEnd(id, seq, reason) {
      bindings.get(id).eventSource.append(turnEnd(seq, reason))
    },
    /** Live inbox splice: the durable event and the Host projection move together. */
    appendInbox(id, seq, data) {
      const binding = bindings.get(id)
      binding.eventSource.append({ type: 'agent/inbox/spliced', seq, time: seq, data })
      const current = binding.projections.faceOf('inbox').getSnapshot() || inboxState()
      binding.projections.set('inbox', applySplice(current, data))
    },
    /** Durable inbox splice only, with the projection frame still in flight. */
    appendInboxEvent(id, seq, data) {
      bindings.get(id).eventSource.append({ type: 'agent/inbox/spliced', seq, time: seq, data })
    },
    /** Projection-only update (baseline refresh / frame without an observable event). */
    setInbox(id, value) {
      bindings.get(id).projections.set('inbox', value)
    },
    loadHistory(id, events, kind) {
      bindings.get(id).eventSource.load(events, kind)
    },
    // interaction helpers
    pending(id, kind, key, extra) {
      statusMap.set(id, Object.assign({ key, kind, sessionId: id }, extra))
      notifyStatus()
    },
    resolved(id) {
      statusMap.delete(id)
      notifyStatus()
    },
    emitRemote(event, ...args) {
      for (const fn of [...(remoteListeners.get(event) || [])]) fn(...args)
    },
    remoteEvents: () => [...remoteListeners.keys()],
    // observation
    getOscCount: () => oscCount,
    getDecodedCount: () => decodedCount,
    freqs,
    gains,
    audioPlays,
    bufferPlays,
    xhrUrls,
    getEffectDisposers: () => effectDisposers,
    dispose: () => { for (const d of effectDisposers) if (typeof d === 'function') d() },
    getSlotReg: () => slotReg,
    setLocale: (id) => { activeLocale = id },
    languages,
    dictionaries,
    storage,
    created,
    renderUI: () => renderSection(false),
    rerenderUI: () => renderSection(true),
    timers,
    fireTimers: () => timers.forEach((t) => { if (!t.cleared && !t.fired) { t.fired = true; t.fn() } }),
    fireTimersMs: (ms) => timers.forEach((t) => {
      if (!t.cleared && !t.fired && t.ms === ms) { t.fired = true; t.fn() }
    }),
    pendingTimersMs: (ms) => timers.filter((t) => !t.cleared && !t.fired && t.ms === ms),
    getBroadcastClass: () => fakeWindow.BroadcastChannel,
    countOf: (pred) => created.filter(pred).length,
    statusMap,
    mountInteractions: () => mountInteractions(),
    statusCount: () => statusSubs.size,
  }
}

// =====================================================================================
// 1. bundle contract: exports, inject list, settings slot, disposer
// =====================================================================================
{
  const env = makeEnv(undefined)
  ok(typeof env.exportsObj.apply === 'function', 'client exports apply')
  ok(Array.isArray(env.exportsObj.inject) && env.exportsObj.inject.includes('sessions'), 'client inject includes sessions')
  ok(!env.exportsObj.inject.includes('connection'), 'client no longer waits on the removed connection event API')
  ok(env.exportsObj.inject.includes('locale') && env.exportsObj.inject.includes('slots'), 'client inject includes locale and slots')
  env.exportsObj.apply(env.ctx)
  const slotReg = env.getSlotReg()
  ok(slotReg && slotReg.name === 'plugins.bundle.config', 'injects the bundle settings slot')
  ok(slotReg.registration.opts.name === slotReg.name && slotReg.registration.opts.key === '@ai-galaxy/dsh-sound',
    'registers the settings page under the scoped package name')
  ok(env.getEffectDisposers().some((d) => typeof d === 'function'), 'detection disposer registered')
  ok(env.remoteEvents().indexOf('user-questions/request') < 0 && env.remoteEvents().indexOf('approval/request') < 0,
    'does not subscribe to the answerer waterflows (registration order would starve a late listener)')
  ok(env.remoteEvents().includes('api-session/error'), 'subscribes to api-session/error for turn-less agent failures')
}

// =====================================================================================
// 2. issue 1 — ask_user_question now rings
// =====================================================================================
{
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  ok(env.getOscCount() === 0, 'startup publishes no sound')

  env.pending('s1', 'question', 'question:s1:call-1')
  ok(env.freqs.includes(FREQ.ding), 'new question pendingInteraction plays questionSound (ding)')

  let before = env.freqs.length
  env.pending('s1', 'question', 'question:s1:call-1') // same request re-published (reconnect replay)
  ok(env.freqs.length === before, 'same pending request key does not ring twice (reconnect / re-render replay)')

  env.resolved('s1')
  before = env.freqs.length
  env.pending('s1', 'question', 'question:s1:call-2')
  ok(env.freqs.length > before, 'next question (new call id) rings again')
}
{
  const env = makeEnv({ questionSound: 'success', planReviewSound: 'complete', approvalSound: 'bell' })
  env.exportsObj.apply(env.ctx)
  env.pending('s1', 'question', 'q1')
  ok(env.freqs.includes(FREQ.success), 'questionSound override honoured')
  env.resolved('s1')
  env.pending('s1', 'plan-review', 'q2')
  ok(env.freqs.includes(FREQ.complete), 'plan-review pending plays planReviewSound')
  env.resolved('s1')
  env.pending('s1', 'approval', 'a1')
  ok(env.freqs.includes(FREQ.bell), 'approval pending plays approvalSound')
}
{
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.pending('s1', 'custom-kind', 'x1')
  ok(env.freqs.includes(FREQ.ding), 'unknown pending kind falls back to the question sound')
}
{
  const env = makeEnv(undefined, { delayInteractions: true })
  env.exportsObj.apply(env.ctx)
  env.pending('s1', 'approval', 'early')
  const release = env.mountInteractions()
  ok(env.statusCount() === 1 && !env.freqs.length, 'late interaction source establishes a quiet baseline')
  env.pending('s1', 'question', 'live')
  ok(env.freqs.length > 0, 'events arrive without a separate session status service')
  const before = env.freqs.length
  release()
  env.pending('s1', 'approval', 'during-reload')
  ok(env.statusCount() === 0, 'the injected scope releases its interaction subscription')
  env.mountInteractions()
  ok(env.statusCount() === 1 && env.freqs.length === before, 'service replacement restores the baseline without replay')
  env.dispose()
  ok(env.statusCount() === 0, 'unload detaches the replacement source')
}
{
  // reload while a question is already open: baseline, no replay sound
  const env = makeEnv(undefined)
  env.statusMap.set('s1', { key: 'q1', kind: 'question', sessionId: 's1' })
  env.exportsObj.apply(env.ctx)
  ok(env.getOscCount() === 0, 'question already pending at page load does not replay a sound')
  env.pending('s1', 'question', 'q2')
  ok(env.freqs.includes(FREQ.ding), 'a later question still rings after the baseline')
}
{
  // attention events ignore quietCurrent (completion-only switch)
  const env = makeEnv({ quietCurrent: true })
  env.exportsObj.apply(env.ctx)
  env.pending('s1', 'question', 'q1')
  ok(env.freqs.includes(FREQ.ding), 'question rings even while its session is the current view')
}
{
  // opening the read-only review of a settled question is not a new request
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.pending('s1', 'question', 'question:s1:call-9', { review: { answers: [] } })
  ok(env.getOscCount() === 0, 'read-only review card of a settled question stays silent')
  env.resolved('s1')
  env.pending('s1', 'question', 'question:s1:call-10')
  ok(env.freqs.includes(FREQ.ding), 'a live question after closing the review still rings')
}
{
  // subagent channel
  const env = makeEnv({ subagentQuestionSound: 'success' })
  env.exportsObj.apply(env.ctx)
  env.setList([env.row({ id: 's1', origin: 'subagent' })])
  env.pending('s1', 'question', 'q1')
  ok(env.freqs.includes(FREQ.success), 'subagent question uses the subagent channel')
}
{
  // enabled=false silences attention events too
  const env = makeEnv({ enabled: false })
  env.exportsObj.apply(env.ctx)
  env.pending('s1', 'question', 'q1')
  ok(env.getOscCount() === 0, 'enabled=false silences question sounds')
}

// =====================================================================================
// 3. issue 2 — user stop is silent, real failures and unexpected stops still ring
// =====================================================================================
{
  // stop of the retained (watched) session: no failure sound
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, stoppedByUser)
  ok(env.getOscCount() === 0, 'user-stopped turn is silent by default (no failure sound)')

  env.setRunning('s1', false)
  ok(env.getOscCount() === 0, 'the following running=false update does not add a completion sound')
  ok(env.pendingTimersMs(500).length === 0, 'no settle timer is left behind after a classified stop')
}
{
  // stop can be given its own sound
  const env = makeEnv({ stoppedSound: 'success', stoppedVolume: 0.5 })
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, stoppedByUser)
  ok(env.freqs.includes(FREQ.success), 'stoppedSound is separately configurable')
}
{
  // real failure keeps the failure sound
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, failed)
  ok(env.freqs.includes(FREQ.bell), 'turn/end error plays the failure sound (bell)')
  const after = env.getOscCount()
  env.setRunning('s1', false)
  ok(env.getOscCount() === after, 'running=false does not replay the failure sound')
}
{
  // unexpected interruptions stay failures: hook cancellation and crash closer
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, { kind: 'aborted', reason: { kind: 'hook', reason: 'deepseek-account/signed-out' } })
  ok(env.freqs.includes(FREQ.bell), 'aborted(hook) — e.g. signed-out — plays the failure sound')
  env.appendTurnEnd('s1', 2, { kind: 'interrupted' })
  ok(env.freqs.filter((f) => f === FREQ.bell).length >= 2, 'interrupted (process exited mid-turn) plays the failure sound')
}
{
  // expected cancellations other than a user stop stay silent
  const env = makeEnv({ stoppedSound: 'none' })
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, { kind: 'aborted', reason: { kind: 'parent' } })
  env.appendTurnEnd('s1', 2, { kind: 'aborted', reason: { kind: 'disposed' } })
  env.appendTurnEnd('s1', 3, { kind: 'blocked' })
  env.appendTurnEnd('s1', 4, { kind: 'max-tokens' })
  env.appendTurnEnd('s1', 5, { kind: 'forked' })
  ok(env.getOscCount() === 0, 'parent/disposed cancellation, blocked, max-tokens and forked endings are silent')
}
{
  // completion still rings, and quietCurrent still suppresses only completion
  const env = makeEnv({ quietCurrent: true })
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.getOscCount() === 0, 'quietCurrent suppresses completion for the current view')

  env.setRetained('s1', 0)
  env.bind('s2')
  env.setList([env.row({ id: 's1', running: false, retainedBy: { mainView: 0 } }), env.row({ id: 's2', running: true, retainedBy: { mainView: 0 } })])
  env.appendTurnEnd('s2', 1, completed)
  ok(env.freqs.includes(FREQ.chime), 'completion for a non-current session plays the chime')
}
{
  // failure is never suppressed by quietCurrent
  const env = makeEnv({ quietCurrent: true })
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, failed)
  ok(env.freqs.includes(FREQ.bell), 'failure still rings for the current view (quietCurrent is completion-only)')
}

// =====================================================================================
// 4. turn-end source semantics: history, ordering, settle window
// =====================================================================================
{
  // opening a session with history must not replay old turn ends
  const env = makeEnv(undefined)
  env.bind('s1', [turnEnd(5, completed)])
  env.exportsObj.apply(env.ctx)
  ok(env.getOscCount() === 0, 'historical turn/end in the initial binding does not ring')
  env.appendTurnEnd('s1', 6, completed)
  ok(env.freqs.includes(FREQ.chime), 'a new turn/end after the baseline rings once')
}
{
  // history reload (replace) and older pages (prepend) are not live turn ends
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.loadHistory('s1', [turnEnd(9, completed)], 'replace')
  env.loadHistory('s1', [turnEnd(10, completed)], 'prepend')
  ok(env.getOscCount() === 0, 'replace/prepend window updates do not ring')

  env.loadHistory('s1', [turnEnd(11, completed)], 'append')
  ok(env.freqs.includes(FREQ.chime), 'append deltas do ring')
}
{
  // bound session whose turn/end is slower than running=false: settle window keeps a stop silent
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.getOscCount() === 0, 'running=false does not play while the retained session may still report a reason')
  ok(env.pendingTimersMs(500).length === 1, 'a settle timer waits for turn/end')
  env.appendTurnEnd('s1', 7, stoppedByUser)
  env.fireTimersMs(500)
  ok(env.getOscCount() === 0, 'late user-stop reason cancels the completion fallback')
}
{
  // unbound session (background work): no reason is available, completion is the fallback
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.freqs.includes(FREQ.chime), 'unbound session completion plays the chime immediately')
  ok(env.pendingTimersMs(500).length === 0, 'no settle timer without a binding')
}
{
  // leaving the session inside the settle window must not swallow the completion
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  env.unbind('s1')
  env.fireTimersMs(500)
  ok(env.freqs.includes(FREQ.chime), 'binding released inside the settle window still plays the fallback completion')
}
{
  // bound session that never reports turn/end still completes (settle fallback)
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  env.fireTimersMs(500)
  ok(env.freqs.includes(FREQ.chime), 'settle fallback plays completion when no turn/end arrives')
}
{
  // subagent completion uses the subagent channel
  const env = makeEnv({ subagentCompletionSound: 'success' })
  env.exportsObj.apply(env.ctx)
  env.setList([env.row({ id: 's1', origin: 'subagent' })])
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.freqs.includes(FREQ.success), 'subagent session completion uses the subagent channel')
}

// A fork's parent records lineage, not delegation. Exercise both parent field names
// through live turn/end, unbound running, and retained-session settle fallback.
for (const parentField of ['parentSessionId', 'parentId']) {
  for (const delivery of ['turn-end', 'running', 'settle']) {
    for (const ignoreSubagent of [false, true]) {
      const env = makeEnv({ ignoreSubagent, subagentCompletionSound: 'success' })
      env.setList([env.row({ id: 's1', [parentField]: 'fork-source' })])
      if (delivery !== 'running') env.bind('s1')
      env.exportsObj.apply(env.ctx)
      env.setRunning('s1', true)
      if (delivery === 'turn-end') env.appendTurnEnd('s1', 1, completed)
      env.setRunning('s1', false)
      env.fireTimers()
      ok(env.freqs[0] === FREQ.chime && env.freqs.filter((f) => f === FREQ.chime).length === 1,
        `fork ${parentField} ${delivery} uses the main completion sound exactly once (ignoreSubagent=${ignoreSubagent})`)
    }
  }
}
{
  const env = makeEnv(undefined)
  env.setList([env.row({ id: 's1', parentSessionId: 'fork-source' })])
  env.bind('s1')
  env.exportsObj.apply(env.ctx)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs[0] === FREQ.chime, 'fork completion is audible with the default silent subagent settings')
}
{
  const env = makeEnv({ ignoreSubagent: true })
  env.setList([env.row({ id: 's1', parentSessionId: 'fork-source' })])
  env.bind('s1', null, null, inboxState([human('follow-up')]))
  env.exportsObj.apply(env.ctx)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs[0] === FREQ.ding, 'fork with human input still uses the main queued-follow-up sound')
}
for (const config of [undefined, { subagentCompletionSound: 'success' }, { subagentCompletionSound: 'success', ignoreSubagent: true }]) {
  for (const retained of [false, true]) {
    const env = makeEnv(config)
    env.setList([env.row({ id: 's1', parentSessionId: 'parent-agent', origin: 'subagent' })])
    if (retained) env.bind('s1')
    env.exportsObj.apply(env.ctx)
    env.setRunning('s1', true)
    if (retained) env.appendTurnEnd('s1', 1, completed)
    env.setRunning('s1', false)
    env.fireTimers()
    if (config && !config.ignoreSubagent) {
      ok(env.freqs[0] === FREQ.success && !env.freqs.includes(FREQ.chime),
        `explicit subagent preserves its configured completion channel (retained=${retained})`)
    } else {
      ok(env.getOscCount() === 0,
        `explicit subagent preserves ${config ? 'ignoreSubagent' : 'default mute'} (retained=${retained})`)
    }
  }
}

// =====================================================================================
// 4b. queued follow-up: a completed turn with human input still in the inbox
// =====================================================================================
{
  // A Host that finishes a turn while a human message is queued immediately starts
  // the next turn, so the turn-end sound must be the dedicated queued one.
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs.includes(FREQ.ding) && !env.freqs.includes(FREQ.chime),
    'completed with a queued human message plays the queued sound instead of the completion chime')

  // The same turn ending without pending input keeps the completion chime.
  const quiet = makeEnv(undefined)
  quiet.exportsObj.apply(quiet.ctx)
  quiet.bind('s1', null, null, inboxState())
  quiet.setRunning('s1', true)
  quiet.appendTurnEnd('s1', 1, completed)
  ok(quiet.freqs.includes(FREQ.chime), 'completed with an empty inbox still plays the completion chime')
}
{
  // Non-human pending work (goal continuation, agent notice) is not a queued follow-up.
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([agentNotice('n1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs.includes(FREQ.chime) && !env.freqs.includes(FREQ.ding),
    'queued agent/goal input does not count as a human follow-up')
}
{
  // A steer that is still pending at the turn boundary also continues the session.
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([], [human('steer-1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs.includes(FREQ.ding), 'an unconsumed human steer at turn end counts as queued')
}
{
  // Live splices arrive on the same ordered log as turn/end: the fold must be current
  // even when the projection frame has not landed yet.
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState())
  env.setRunning('s1', true)
  env.appendInboxEvent('s1', 2, { target: 'next-turn', start: 0, inserted: [human('m2')] })
  env.appendTurnEnd('s1', 3, completed)
  ok(env.freqs.includes(FREQ.ding), 'a human message queued just before turn/end switches the sound to queued')
}
{
  // Queue consumed before the turn ends: back to the completion chime.
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendInbox('s1', 2, { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  env.appendTurnEnd('s1', 3, completed)
  ok(env.freqs.includes(FREQ.chime), 'a drained queue at turn end plays the completion chime again')
}
{
  // 0.6.0 configs without the queued fields: the sanitizer supplies the bundled default
  // and a config write persists it.
  const env = makeClient({ completionSound: 'chime' })
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.bufferPlays.length === 1, 'an older config gets the queued default sound')
  env.renderUI()
  const enabledSwitch = env.created.find((n) => n.type === 'button' && n.props.role === 'switch')
  enabledSwitch.props.onClick()
  const stored = JSON.parse(env.storage.get('dsh-sound:config'))
  ok(stored.queuedSound === 'queued' && stored.queuedVolume === 1, 'a config write persists queuedSound / queuedVolume')
  ok(stored.subagentQueuedSound === undefined, 'the queued event has no subagent counterpart')
}
{
  // queuedSound / queuedVolume are independent of completionSound / completionVolume.
  const env = makeEnv({ completionVolume: 0.9, queuedSound: 'success', queuedVolume: 0.5 })
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs.includes(FREQ.success), 'queuedSound is separately configurable')
  ok(env.gains[0] === 0.2 * 0.5, 'queuedVolume scales the queued sound gain, not completionVolume')
}
{
  // queuedSound:none mutes the queued case only.
  const env = makeEnv({ queuedSound: 'none' })
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.getOscCount() === 0, 'queuedSound none mutes the queued event')
}
{
  // quietCurrent treats the queued sound as a completion-family sound.
  const env = makeEnv({ quietCurrent: true })
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.getOscCount() === 0, 'quietCurrent suppresses the queued sound for the current view')
}
{
  // A failure keeps the failure sound even with queued work.
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, failed)
  ok(env.freqs.includes(FREQ.bell) && !env.freqs.includes(FREQ.ding), 'a failed turn keeps the failure sound')
}
{
  // A user stop keeps its own channel as well.
  const env = makeEnv({ stoppedSound: 'success' })
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, stoppedByUser)
  ok(env.freqs.includes(FREQ.success) && !env.freqs.includes(FREQ.ding), 'a user stop keeps the stopped sound')
}
{
  // Subagent sessions queue parent work, never human input: keep the subagent channel.
  const env = makeEnv({ subagentCompletionSound: 'success' })
  env.exportsObj.apply(env.ctx)
  env.setList([env.row({ id: 's1', origin: 'subagent' })])
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs.includes(FREQ.success) && !env.freqs.includes(FREQ.ding),
    'subagent completion keeps its own channel even with a queue')
}
{
  // A binding without the projections face (bare double / runtime without the
  // projection store) degrades to the completion chime instead of throwing.
  const env = makeEnv(undefined, { withoutProjections: true })
  env.exportsObj.apply(env.ctx)
  env.bind('s1', null, null, inboxState([human('m1')]))
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, completed)
  ok(env.freqs.includes(FREQ.chime), 'a binding without projections still plays the completion chime (no crash)')
}


{
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.emitRemote('api-session/error', 's1', 'boom')
  ok(env.freqs.includes(FREQ.bell), 'api-session/error plays the failure sound')
  const after = env.getOscCount()
  env.emitRemote('api-session/error', 's1', 'boom')
  ok(env.getOscCount() === after, 'repeated agent error within the dedupe window is suppressed')
}
{
  const env = makeEnv({ subagentFailureSound: 'complete' })
  env.exportsObj.apply(env.ctx)
  env.setList([env.row({ id: 's1', origin: 'subagent' })])
  env.emitRemote('api-session/error', 's1', 'boom')
  ok(env.freqs.includes(FREQ.complete), 'subagent agent error uses the subagent channel')
}

// =====================================================================================
// 6. goal blocked projection
// =====================================================================================
{
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.setList([env.row({ id: 's1', projectionValues: { goal: { phase: 'active' } } })])
  ok(env.getOscCount() === 0, 'goal active produces no sound')
  env.setList([env.row({ id: 's1', projectionValues: { goal: { phase: 'blocked' } } })])
  ok(env.freqs.includes(FREQ.ding), 'goal blocked transition plays goalBlockedSound')
  const after = env.getOscCount()
  env.setList([env.row({ id: 's1', projectionValues: { goal: { phase: 'blocked' } } })])
  ok(env.getOscCount() === after, 'goal staying blocked does not repeat')
}
{
  // already blocked at page load: baseline, no sound
  const env = makeEnv(undefined)
  env.setList([env.row({ id: 's1', projectionValues: { goal: { phase: 'blocked' } } })])
  env.exportsObj.apply(env.ctx)
  ok(env.getOscCount() === 0, 'goal already blocked at page load does not ring')
}

// =====================================================================================
// 7. audio paths, volume, config sanitization / migration
// =====================================================================================
{
  // per-event volume isolation
  const env = makeEnv({ completionVolume: 0.4, questionVolume: 1 })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.gains.length > 0 && env.gains[0] === 0.22 * 0.4, 'completionVolume 0.4 scales the chime gain')
  env.pending('s1', 'question', 'q1')
  ok(env.gains.indexOf(0.3) >= 0, 'questionVolume 1 keeps the ding gain at 0.3')
}
{
  // master volume: one control scales both channels on top of each event volume
  const env = makeEnv({ masterVolume: 0.5, completionVolume: 0.25 })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.gains.length > 0 && env.gains[0] === 0.22 * 0.125, 'masterVolume multiplies the event volume (chime gain scaled by 0.25 x 0.5)')
  env.pending('s1', 'question', 'q1')
  ok(env.gains.indexOf(0.3 * 0.5) >= 0, 'masterVolume scales attention events as well (questionVolume 1 x 0.5)')
}
{
  // a missing or invalid master volume resolves to 1: existing configs sound the same
  for (const seeded of [undefined, {}, { masterVolume: 'loud' }, { masterVolume: 2 }, { masterVolume: -1 }]) {
    const env = makeEnv(seeded)
    env.exportsObj.apply(env.ctx)
    env.setRunning('s1', true)
    env.setRunning('s1', false)
    ok(env.gains[0] === 0.22, 'masterVolume ' + (seeded ? String(seeded.masterVolume) : 'absent') + ' resolves to 1 (unchanged chime gain)')
  }
}
{
  const env = makeEnv({ masterVolume: 0.5, subagentCompletionSound: 'success' })
  env.setList([env.row({ id: 's1', origin: 'subagent' })])
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.gains.length > 0 && env.gains[0] === 0.2 * 0.5, 'masterVolume scales the subagent channel as well')
}
{
  // previews use the effective volume: what you hear is what the event will play
  const env = makeEnv({ masterVolume: 0.5 })
  env.exportsObj.apply(env.ctx)
  env.renderUI()
  env.created.find((n) => n.type === 'input' && n.props.type === 'radio' && n.props.name === 'dsh-sound-completion' && n.props.value === 'bell').props.onClick()
  ok(env.gains.length > 0 && env.gains[0] === 0.26 * 0.5, 'clicking a sound option previews it at the master volume')
}
{
  // master volume 0 is a clean mute: nothing is scheduled at all, because a gain
  // envelope cannot ramp exponentially to 0 (RangeError in real browsers)
  const env = makeEnv({ masterVolume: 0, completionSound: 'data:audio/mp3;base64,AAAA' })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  env.pending('s1', 'question', 'q1')
  env.emitRemote('api-session/error', 's1', 'boom')
  ok(env.getOscCount() === 0, 'masterVolume 0 mutes synthesized sounds without scheduling any oscillator')
  ok(env.xhrUrls.length === 0 && env.bufferPlays.length === 0, 'masterVolume 0 skips the custom-audio decode path too')
  env.renderUI()
  env.created.find((n) => n.type === 'input' && n.props.type === 'radio' && n.props.name === 'dsh-sound-approval' && n.props.value === 'ding').props.onClick()
  ok(env.getOscCount() === 0, 'masterVolume 0 silences previews as well')
}
{
  // an event volume of 0 gets the same treatment instead of ramping to 0
  const env = makeEnv({ completionVolume: 0 })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.getOscCount() === 0, 'an event volume of 0 schedules nothing')
}
{
  // data URL completion via Web Audio decode
  const env = makeEnv({ completionSound: 'data:audio/mp3;base64,AAAA' })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.audioPlays.length === 0, 'data URL does not use the HTMLAudio path')
  ok(env.xhrUrls[0] === 'data:audio/mp3;base64,AAAA' && env.bufferPlays.length === 1, 'data URL decoded and played via Web Audio')
}
{
  // data URL fallback when Web Audio is unavailable
  const env = makeEnv({ completionSound: 'data:audio/mp3;base64,BB' }, { noAudioContext: true })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.audioPlays.length === 1 && env.audioPlays[0] === 'data:audio/mp3;base64,BB', 'no Web Audio: falls back to the Audio element')
}
{
  // silent event values
  const env = makeEnv({ completionSound: 'none', questionSound: 'none', stoppedSound: 'none' })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  env.pending('s1', 'question', 'q1')
  ok(env.getOscCount() === 0, 'sound value none mutes every event kind')
}
{
  // garbage config is sanitized
  const env = makeEnv({ enabled: 'yes', completionSound: 42, approvalVolume: 'loud' })
  let threw = false
  try {
    env.exportsObj.apply(env.ctx)
    env.setRunning('s1', true)
    env.setRunning('s1', false)
  } catch (e) { threw = true; console.log(e) }
  ok(!threw, 'garbage config does not crash')
  ok(env.bufferPlays.length === 1, 'invalid values fall back to the bundled completion clip')
}
{
  // legacy 0.2.0 config migration
  const env = makeEnv({
    defaultSound: 'bell',
    attentionSound: 'ding',
    volume: 0.5,
    debounceMs: 400,
    workspaces: [{ workspaceId: 'w1', sound: 'ding' }],
    voiceName: '晓晓',
    voiceRate: 1.15,
    attentionPhrase: '需要你的确认',
  })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.freqs[0] === FREQ.bell, 'legacy defaultSound migrates to completionSound (bell)')
  ok(env.gains[0] === 0.26, 'legacy global volume stays ignored (the master volume is a new key, not the 0.2.0 volume)')
}
{
  // legacy voice values degrade to the kind default
  const env = makeEnv({ defaultSound: 'voice:我做完啦！', failureSound: 'voice' })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.bufferPlays.length === 1, 'legacy voice completion uses the bundled default')
}
{
  // 0.4.x config without stopped fields: defaults apply and the next write persists them
  const env = makeEnv({ completionSound: 'chime', failureSound: 'bell' })
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, stoppedByUser)
  ok(env.getOscCount() === 0, 'existing 0.4.x config gets the new silent stopped default')
  env.renderUI()
  const enabledSwitch = env.created.find((n) => n.type === 'button' && n.props.role === 'switch')
  enabledSwitch.props.onClick()
  const stored = JSON.parse(env.storage.get('dsh-sound:config'))
  ok(stored.stoppedSound === 'none' && stored.stoppedVolume === 1, 'a config write persists stoppedSound=none / stoppedVolume=1')
  ok(stored.subagentStoppedSound === 'none' && stored.subagentStoppedVolume === 1, 'a config write persists the subagent stopped defaults')
}

// =====================================================================================
// 8. disposal and state pruning
// =====================================================================================
{
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.dispose()
  env.appendTurnEnd('s1', 1, failed)
  env.pending('s1', 'question', 'q1')
  env.emitRemote('api-session/error', 's1', 'boom')
  env.setRunning('s1', false)
  ok(env.getOscCount() === 0, 'disposed detection stops reacting to every source')
}
{
  // a removed session re-added later must not look like a turn end
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setList([])
  env.setList([env.row({ id: 's1', running: false })])
  ok(env.getOscCount() === 0, 're-created session starts fresh — no phantom completion')
}

// =====================================================================================
// 9. multi-tab dedupe
// =====================================================================================
{
  const env = makeEnv({ completionSound: 'ding' }, { withBroadcast: true })
  const BC = env.getBroadcastClass()
  const other = new BC('dsh-sound')
  let seen = null
  other.onmessage = (ev) => {
    seen = ev.data
    if (seen && seen.t === 'hello') other.postMessage({ t: 'hello-ack' })
    if (seen && seen.t === 'intent') other.postMessage({ t: 'intent', key: seen.key, nonce: 0 })
  }
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  env.fireTimersMs(500)
  ok(seen && seen.t === 'intent' && seen.key === 'status:s1', 'play intent broadcast to other tabs')
  ok(env.timers.some((t) => t.ms === 40), 'play deferred 40ms for the cross-tab tie-break')
  ok(env.timers.filter((t) => t.ms === 40).every((t) => t.cleared), 'the other tab\'s intent cancels the deferred play')
  env.fireTimers()
  ok(env.getOscCount() === 0, 'other tab wins the tie-break; this tab stays silent')
}
{
  const env = makeEnv({ completionSound: 'ding' }, { withBroadcast: true })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.pendingTimersMs(40).length === 0, 'single tab does not defer for a handshake')
  ok(env.freqs[0] === FREQ.ding, 'single tab plays immediately')
}

// =====================================================================================
// 10. settings UI
// =====================================================================================
{
  const env = makeClient(undefined)
  env.exportsObj.apply(env.ctx)
  let threw = false
  try { env.renderUI() } catch (e) { threw = true; console.log(e) }
  ok(!threw, 'Section renders without throwing')

  const tabs = env.created.filter((n) => n.type === 'button' && n.props.role === 'tab')
  ok(tabs.length === 2 && tabs[0].props['aria-selected'] === 'true' && tabs[1].props['aria-selected'] === 'false', 'renders 主 Agent / 子代理 tabs with the main tab active')

  const groups = env.created.filter((n) => n.props && n.props.role === 'radiogroup')
  ok(groups.length === 8, 'main tab renders eight event rows (completion, queued, stopped, approval, question, plan-review, goal-blocked, failure)')
  ok(groups[0].props['data-kind'] === 'completion' && groups[1].props['data-kind'] === 'queued' && groups[2].props['data-kind'] === 'stopped'
    && groups[3].props['data-kind'] === 'approval',
    'radio groups are named per event kind, with queued second and stopped third')

  const radios = env.created.filter((n) => n.type === 'input' && n.props.type === 'radio')
  const defaults = ['finished','queued','none','attention','attention','attention','attention','failed']
  for (const group of groups) {
    const row = radios.filter(r => r.props.name === 'dsh-sound-' + group.props['data-kind'])
    ok(row.map(r => r.props.value).join() === 'ding,chime,bell,complete,success,none,local,finished,queued,attention,failed',
      'each event has independently scoped options: ' + group.props['data-kind'])
  }
  ok(radios.length === 88, 'eight rows have eleven sound choices each')
  ok(radios.filter(r => r.props.checked).map(r => r.props.value).join() === defaults.join(), 'all event defaults match the Host')
  for (const key of new Set(defaults)) {
    if (key === 'none') continue
    const button = radios.find(r => r.props.value === key)
    button.props.onClick()
    const bytes = readFileSync(new URL('../src/client/audio/' + key + '.mp3', import.meta.url))
    ok(env.xhrUrls.at(-1) === 'data:audio/mpeg;base64,' + bytes.toString('base64'), key + ' plays the packaged clip')
  }
  ok(env.bufferPlays.length === 4, 'all four clips use the Web Audio path')

  const ranges = env.created.filter((n) => n.type === 'input' && n.props.type === 'range' && n.props['aria-label'] !== '全局音量')
  ok(ranges.length === 8, 'renders eight independent event volume sliders')
  ok(ranges.every((r) => r.props.min === 0 && r.props.max === 100), 'volume sliders range 0-100')
  ok(ranges.every((r) => r.props.step === 1), 'volume sliders use 1% steps')

  const switches = env.created.filter((n) => n.type === 'button' && n.props.role === 'switch')
  ok(switches.length === 1 && switches[0].props['aria-checked'] === 'true', 'renders the enabled switch')

  const audioInputs = env.created.filter((n) => n.type === 'input' && n.props.type === 'file' && n.props.accept === 'audio/*')
  ok(audioInputs.length === 0, 'no local file pickers when builtin sounds are selected')

  const ioButtons = env.created.filter((n) => n.type === 'button' && (n.children[0] === '导出' || n.children[0] === '导入'))
  ok(ioButtons.length === 2, 'export/import remain as two buttons')

  const before = env.getOscCount()
  const bellRadio = radios.find((r) => r.props.name === 'dsh-sound-completion' && r.props.value === 'bell')
  bellRadio.props.onClick()
  ok(env.getOscCount() === before + 4 && env.freqs.includes(FREQ.bell), 'clicking a Radio.Button selects and plays it (bell)')
  bellRadio.props.onClick()
  ok(env.getOscCount() === before + 8, 'clicking the selected Radio.Button replays it')
  const beforeNone = env.getOscCount()
  radios.find((r) => r.props.name === 'dsh-sound-completion' && r.props.value === 'none').props.onClick()
  ok(env.getOscCount() === beforeNone, 'clicking 静音 plays nothing')
}

// =====================================================================================
// 10b. settings UI — master volume at the top of the panel
// =====================================================================================
{
  const env = makeEnv({ masterVolume: 0.35 })
  env.exportsObj.apply(env.ctx)
  env.renderUI()
  const isMaster = (n) => n.type === 'input' && n.props.type === 'range' && n.props['aria-label'] === '全局音量'
  const master = env.created.find(isMaster)
  ok(!env.created.some(n => n.type === 'h2'), 'the plugin manager owns the page heading')
  ok(!!master, 'renders the 全局音量 slider')
  ok(master.props.min === 0 && master.props.max === 100 && master.props.step === 1 && master.props.value === 35,
    'master slider is a 0-100 range showing the stored value (35%)')
  const masterIndex = env.created.indexOf(master)
  const switchIndex = env.created.findIndex((n) => n.type === 'button' && n.props.role === 'switch')
  const firstTab = env.created.findIndex((n) => n.type === 'button' && n.props.role === 'tab')
  ok(masterIndex > switchIndex && masterIndex < firstTab, 'master slider sits below the master switch and above the 主 Agent / 子代理 tabs')
  const masterRow = env.created.find((n) => n.type === 'div' && n.props.className === 'dns-notify-row'
    && n.children[0] && n.children[0].type === 'span' && n.children[0].children[0] === '全局音量')
  const title = masterRow.children[0]
  const controls = masterRow.children[1]
  ok(title.props.className === 'dns-notify-title', 'master row is labelled 全局音量 in the same title style as the event rows')
  const readout = controls.children[1]
  ok(controls.props.className === 'dns-notify-controls' && controls.children[0] === master
    && readout.type === 'span' && readout.props.className === 'dns-notify-pct' && readout.children[0] === '35%',
    'master row shows the percentage readout')
  ok(master.props.disabled === false, 'master slider is operable while sounds are enabled')

  master.props.onChange({ target: { value: '60' } })
  const stored = JSON.parse(env.storage.get('dsh-sound:config'))
  ok(stored.masterVolume === 0.6, 'moving the master slider persists masterVolume')
  ok(stored.enabled === true && stored.completionSound === 'chime' && stored.completionVolume === 1,
    'changing the master volume leaves the event settings untouched')
  env.renderUI()
  ok(env.created.find(isMaster).props.value === 60, 'the panel re-renders with the master slider at the new value')

  // the slider lives outside the tab content, so it stays put on the subagent tab
  env.created.find((n) => n.type === 'button' && n.props.role === 'tab' && n.children[0] === '子代理').props.onClick()
  env.rerenderUI()
  ok(env.created.some(isMaster), 'master slider stays visible on the subagent tab')
}
{
  // disabled plugin: the master row is dimmed and the slider is not operable
  const env = makeEnv({ enabled: false })
  env.exportsObj.apply(env.ctx)
  env.renderUI()
  const master = env.created.find((n) => n.type === 'input' && n.props.type === 'range' && n.props['aria-label'] === '全局音量')
  ok(master.props.disabled === true, 'master slider is disabled while sounds are disabled')
  ok(env.created.some((n) => n.type === 'div' && n.props.className === 'dns-notify-row is-disabled'),
    'master row uses the same disabled styling as the event rows')
  env.created.find((n) => n.type === 'button' && n.props.role === 'switch').props.onClick()
  env.renderUI()
  ok(env.created.some((n) => n.type === 'input' && n.props.type === 'range' && n.props['aria-label'] === '全局音量' && n.props.disabled === false),
    'turning sounds back on re-enables the master slider')
}

// =====================================================================================
// 11. settings UI — local files, locales, subagent tab
// =====================================================================================
{
  const env = makeEnv({ completionSound: 'audio:a1', failureSound: 'data:audio/mp3;base64,AA' })
  env.exportsObj.apply(env.ctx)
  env.renderUI()
  const radios = env.created.filter((n) => n.type === 'input' && n.props.type === 'radio')
  ok(radios.length === 88, 'Radio.Button groups still render with local values')
  ok(radios[6].props.checked === true, 'completion 本地文件 Radio.Button is checked for an audio: value')
  const audioInputs = env.created.filter((n) => n.type === 'input' && n.props.type === 'file' && n.props.accept === 'audio/*')
  ok(audioInputs.length === 2, 'file pickers appear below events with a local file selected')
  const fileButtons = env.created.filter((n) => n.type === 'button' && ['选择', '更换'].includes(n.children[0]))
  ok(fileButtons.length === 2, 'file rows render 选择/更换 buttons')
  const names = env.created.filter((n) => n.type === 'span' && n.props.className === 'dns-notify-file-name')
  ok(names.length === 2, 'file rows show clickable file names')
  names[0].props.onClick()
  names[1].props.onClick()
  ok(env.audioPlays.length === 0, 'file-name clicks do not use the HTMLAudio fallback')
  ok(env.xhrUrls[0] === 'data:audio/mp3;base64,AA' && env.bufferPlays.length === 1, 'clicking the chosen file name decodes and plays it via Web Audio')
}
{
  const env = makeEnv({ completionSound: 'audio:a1' })
  env.exportsObj.apply(env.ctx)
  env.renderUI()
  const chime = env.created
    .filter((n) => n.type === 'input' && n.props.type === 'radio')
    .find((r) => r.props.name === 'dsh-sound-completion' && r.props.value === 'chime')
  chime.props.onChange()
  const afterBuiltin = JSON.parse(env.storage.get('dsh-sound:config'))
  ok(afterBuiltin.completionSound === 'chime', 'switching to a builtin stores the builtin key')
  ok(afterBuiltin.localFiles && afterBuiltin.localFiles.completion === 'audio:a1', 'the chosen local file is stashed, not removed')
  env.renderUI()
  const radios2 = env.created.filter((n) => n.type === 'input' && n.props.type === 'radio')
  ok(radios2[1].props.checked === true, 'chime is selected after leaving local')
  ok(env.created.filter((n) => n.type === 'input' && n.props.type === 'file' && n.props.accept === 'audio/*').length === 0, 'file row hides while a builtin is selected')
  radios2.find((r) => r.props.name === 'dsh-sound-completion' && r.props.value === 'local').props.onChange()
  ok(JSON.parse(env.storage.get('dsh-sound:config')).completionSound === 'audio:a1', 'switching back to 本地文件 restores the same file')
}
{
  // every product-facing key exists in all four dictionaries
  const env = makeEnv(undefined)
  env.exportsObj.apply(env.ctx)
  const productKeys = [
    'sound.finished', 'sound.attention', 'sound.ding', 'sound.chime', 'sound.bell', 'sound.complete', 'sound.success', 'sound.none', 'sound.local',
    'event.queued', 'event.stopped', 'event.approval', 'event.question', 'event.planReview', 'event.goalBlocked', 'event.failure',
    'file.embeddedAudio', 'file.noneSelected', 'file.replace', 'file.choose', 'file.clickToPlay',
    'status.saveFailed', 'status.configUnavailable', 'section.title', 'section.enabled', 'tab.mainAgent', 'tab.subagents', 'subagent.ignoreEvents',
    'transfer.title', 'transfer.export', 'transfer.import', 'control.volume', 'control.masterVolume', 'control.play',
  ]
  ok(env.languages.get('pt-BR').label === 'Português (Brasil)', 'pt-BR language is registered')
  ok(env.languages.get('es').label === 'Español', 'Spanish language is registered')
  for (const language of ['zh', 'en', 'pt-BR', 'es']) {
    const dictionary = env.dictionaries.get('dsh-sound/' + language)
    ok(!!dictionary && Object.keys(dictionary).length === productKeys.length && productKeys.every((key) => typeof dictionary[key] === 'string' && dictionary[key].length > 0),
      language + ' has every product-facing translation key')
  }
  env.setLocale('en')
  env.renderUI()
  ok(env.created.some((n) => n.type === 'span' && n.children[0] === 'Stopped'), 'en shows the new Stopped event label')
  ok(env.created.some((n) => n.type === 'span' && n.children[0] === 'Master volume'), 'en labels the master volume row')
  env.setLocale('zh')
  env.renderUI()
  ok(env.created.some((n) => n.type === 'span' && n.children[0] === '用户停止'), 'zh 用户停止 event label rendered')
}
{
  // borrowed locale IDs survive disposal
  const borrowedPt = { id: 'PTbr', label: 'Borrowed Portuguese' }
  const borrowedEs = { id: 'ES', label: 'Borrowed Spanish' }
  const env = makeEnv({ _localeLanguages: [['PTbr', borrowedPt], ['ES', borrowedEs]] })
  env.exportsObj.apply(env.ctx)
  ok(env.languages.get('PTbr') === borrowedPt && env.languages.get('ES') === borrowedEs, 'case-insensitive locale guards preserve borrowed registrations')
  ok(env.dictionaries.has('dsh-sound/pt-BR') && env.dictionaries.has('dsh-sound/es'), 'plugin registers dictionaries for borrowed locale IDs')
  env.dispose()
  ok(env.languages.get('PTbr') === borrowedPt && env.languages.get('ES') === borrowedEs, 'disposing the plugin does not remove borrowed locale registrations')
}
{
  // Newly installed clients start with every subagent row muted.
  const env = makeClient(undefined)
  env.exportsObj.apply(env.ctx)
  env.renderUI()
  const subagentTab = env.created.find((n) => n.type === 'button' && n.props.role === 'tab' && n.children[0] === '子代理')
  subagentTab.props.onClick()
  env.rerenderUI()
  const groups = env.created.filter((n) => n.props && n.props.role === 'radiogroup')
  const checked = env.created.filter(n => n.type === 'input' && n.props.type === 'radio' && n.props.checked)
  ok(checked.length === 7 && checked.every(n => n.props.value === 'none'), 'all seven subagent sounds default to mute')
  ok(groups.length === 7 && groups[0].props['data-kind'] === 'subagent-completion' && groups[1].props['data-kind'] === 'subagent-stopped',
    'subagent tab renders seven rows including subagent-stopped')
  ok(!groups.some((g) => g.props['data-kind'] === 'subagent-queued'),
    'the queued row has no subagent counterpart (queues there come from the parent agent)')
}

// =====================================================================================
// 12. missing optional services degrade gracefully
// =====================================================================================
{
  // no uiSession: completion still works, question sounds are simply absent
  const env = makeEnv(undefined, { withoutUiSession: true })
  env.exportsObj.apply(env.ctx)
  env.setRunning('s1', true)
  env.setRunning('s1', false)
  ok(env.freqs.includes(FREQ.chime), 'completion detection works without uiSession')
  env.pending('s1', 'question', 'q1')
  ok(!env.freqs.includes(FREQ.ding), 'no question sound without the status service (no crash)')
}
{
  // no remote: turn/end classification still works, api-session/error is skipped
  const env = makeEnv(undefined, { withoutRemote: true })
  env.exportsObj.apply(env.ctx)
  env.bind('s1')
  env.setRunning('s1', true)
  env.appendTurnEnd('s1', 1, failed)
  ok(env.freqs.includes(FREQ.bell), 'turn/end failure works without the remote service')
}

{
  const bus = new Map()
  const a = makeEnv({}, {withBroadcast: true, bus})
  const b = makeEnv({}, {withBroadcast: true, bus})
  for (const env of [a,b]) env.exportsObj.apply(env.ctx)
  a.bind('s1')
  for (const seq of [1,2]) {
    for (const env of [a,b]) env.setRunning('s1', true)
    if (seq === 1) b.setRunning('s1', false)
    a.appendTurnEnd('s1', seq, completed)
    a.setRunning('s1', false)
    if (seq === 2) b.setRunning('s1', false)
    for (const env of [a,b]) { env.fireTimersMs(500); env.fireTimersMs(40) }
  }
  ok(a.freqs.filter(f => f === FREQ.chime).length === 2 && !b.freqs.length, 'two adjacent completions use the retained tab once each, in either order')
  a.appendTurnEnd('s1', 3, failed)
  ok(a.pendingTimersMs(40).length === 1, 'pending intent before disposal')
  a.dispose()
  a.fireTimers()
  ok(!a.freqs.includes(FREQ.bell) && bus.get('dsh-sound').length === 1, 'disposal cancels pending playback and closes the channel')
  b.dispose()
}
{
  const transactions = []
  const deleted = []
  const options = { blocked: true, indexedDB: { open() {
    const req = {result: {transaction() {
      const tx = {objectStore: () => ({get() { const read = {}; queueMicrotask(() => read.onsuccess()); return read }, put() { transactions.push(tx) }, delete(id) { deleted.push(id) }})}
      return tx
    }}}
    queueMicrotask(() => req.onsuccess())
    return req
  }} }
  const env = makeEnv({completionSound: 'audio:original'}, options)
  env.exportsObj.apply(env.ctx)
  const config = () => JSON.parse(env.storage.get('dsh-sound:config'))
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const pick = async () => {
    env.renderUI()
    env.created.find(n => n.props.accept === 'audio/*').props.onChange({target:{files:[{name:'sample'}]}})
    await tick()
  }
  await pick()
  transactions.shift().oncomplete()
  await tick()
  env.renderUI()
  ok(config().completionSound === 'audio:original' && !deleted.includes('original') && env.created.some(n => n.props.role === 'alert'), 'failed save preserves old audio and surfaces the failure')
  options.blocked = false
  await pick()
  env.created.find(n => n.props.name === 'dsh-sound-completion' && n.props.value === 'none').props.onChange()
  transactions.shift().oncomplete()
  await tick()
  env.renderUI()
  ok(config().completionSound === 'none' && !deleted.includes('original') && !env.created.some(n => n.props.role === 'alert'), 'late upload cannot replace mute and successful retry clears the alert')
  env.created.find(n => n.props.name === 'dsh-sound-completion' && n.props.value === 'local').props.onChange()
  await pick()
  transactions.shift().oncomplete()
  await tick()
  ok(config().completionSound.startsWith('audio:') && deleted.includes('original'), 'successful replacement retires the unreferenced file')
}
console.log(failures === 0 ? 'ALL CLIENT TESTS PASSED' : failures + ' FAILURES')
process.exit(failures === 0 ? 0 : 1)
