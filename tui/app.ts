// app.ts - the chat UI: state, view and keys. Nothing here touches a terminal, so the same code
// renders in runApp (main.ts) and in createTestApp (snapshot.ts).
//
// Layout, like a web app: a header bar with status pills, a sidebar menu on the left, the selected
// view in the main pane, and a status bar. Monokai colours on a painted background; Markdown and
// component text that would otherwise fall back to the terminal's default background are re-styled
// onto it at the end of every frame.
import {
  createKeymap,
  createMarkdown,
  defaultTheme,
  drawBox,
  drawHelp,
  drawLines,
  type Frame,
  Input,
  type Key,
  Listbox,
  type Line,
  mergeStyles,
  paint,
  type Rect,
  ScrollArea,
  split,
  type StyleInput,
  Textarea,
  text,
  truncate,
  widthOf,
  wrap,
  type Theme,
} from "tui"
import { basename, join } from "node:path"
import {
  DOJO,
  PRESETS,
  type Preset,
  SESSIONS,
  type ChatMessage,
  type OpencodeSync,
  type ServerConfig,
  type ServerState,
  type SessionInfo,
  type StreamHandlers,
  type StreamOptions,
  type StreamStats,
} from "./llama.ts"

export type AppHandle = { redraw(): void; exit(code?: number): void }

export type Message =
  | { role: "user"; content: string; at: number }
  | {
      role: "assistant"
      content: string
      reasoning: string
      reasoningTokens: number
      at: number
      pending: boolean
      stats?: StreamStats
    }

export type View = "chat" | "sessions" | "models" | "server" | "settings" | "help"

export interface SessionRecord {
  role: "user" | "assistant"
  content: string
  reasoning?: string
  reasoningTokens?: number
  at: number
  stats?: StreamStats
}

export interface ChatState {
  view: View
  messages: Message[]
  draft: string
  systemPrompt: string
  server: ServerState
  busy: "idle" | "streaming"
  queued: boolean // a message is waiting for the server to come up
  thinking: boolean
  showReasoning: boolean
  english: boolean // the server-side chat template that forces English replies (applies at the next start)
  models: string[]
  modelChoice: string | null
  sessions: SessionInfo[]
  serverConf: ServerConfig | null
  runningContext: number | undefined
  vram: number | undefined
  notice: { text: string; tone: "info" | "error"; until: number } | null
  sessionFile: string | null
  streamStarted: number | null
  streamTokens: number
  highlight: Record<string, string> // per list: the highlighted item's value
  pendingFocus: string | null // a part to focus once the frame that draws it is up
}

export interface Deps {
  health(): Promise<{ running: boolean; model?: string }>
  listModels(): Promise<string[]>
  listSessions(): Promise<SessionInfo[]>
  readSession(file: string): Promise<SessionRecord[]>
  runScript(name: "start.sh" | "stop.sh", args: string[], onLine?: (line: string) => void, env?: Record<string, string>): Promise<number>
  streamChat(messages: ChatMessage[], options: StreamOptions, handlers: StreamHandlers): Promise<void>
  vramUsedMiB(): Promise<number | undefined>
  appendSession(file: string, record: unknown): Promise<void>
  readServerConfig(): Promise<ServerConfig>
  writeServerConfig(config: ServerConfig): Promise<void>
  syncOpencodeWindow(context: number, modelId?: string | null): Promise<OpencodeSync | null>
  runningContext(): Promise<number | undefined>
  reportError?(where: string, error: unknown): void
}

export const DEFAULT_SYSTEM_PROMPT = "You are a helpful assistant."

// ---- Monokai ----------------------------------------------------------------------------
export const palette = {
  bg: "#272822",
  sidebar: "#1e1f1c",
  raised: "#2f302a",
  input: "#3e3d32",
  border: "#49483e",
  fg: "#f8f8f2",
  muted: "#75715e",
  pink: "#f92672",
  green: "#a6e22e",
  aqua: "#66d9ef",
  orange: "#fd971f",
  purple: "#ae81ff",
  yellow: "#e6db74",
} as const

export const surface = {
  app: { bg: palette.bg, fg: palette.fg },
  sidebar: { bg: palette.sidebar, fg: palette.fg },
  raised: { bg: palette.raised, fg: palette.fg },
} satisfies Record<string, StyleInput>

export const theme: Theme = {
  ...defaultTheme,
  primary: { fg: palette.green, bold: true },
  success: { fg: palette.green },
  destructive: { fg: palette.pink },
  muted: { fg: palette.muted },
  highlight: { bg: palette.input, fg: palette.fg },
  selected: { bg: palette.input, fg: palette.fg },
  code: { fg: palette.fg, bg: palette.sidebar },
  link: { fg: palette.green, underline: true },
  heading: { fg: palette.aqua, bold: true },
  border: { fg: palette.border },
  match: { fg: palette.bg, bg: palette.yellow },
  warning: { fg: palette.orange },
  info: { fg: palette.aqua },
  hover: { bg: palette.raised, fg: palette.fg },
  active: { bg: palette.input, fg: palette.fg },
  surface: { bg: palette.bg },
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-")
const klabel = (tokens: number) => `${Math.round(tokens / 1024)}k`

const VIEWS: { id: View; label: string; key: string }[] = [
  { id: "chat", label: "Chat", key: "f6" },
  { id: "sessions", label: "Sessions", key: "f5" },
  { id: "models", label: "Models", key: "f2" },
  { id: "server", label: "Server", key: "f3" },
  { id: "settings", label: "Settings", key: "f4" },
  { id: "help", label: "Help", key: "f1" },
]

export function createChat(deps: Deps) {
  const state: ChatState = {
    view: "chat",
    messages: [],
    draft: "",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    server: { kind: "stopped" },
    busy: "idle",
    queued: false,
    thinking: true,
    showReasoning: true,
    english: true,
    models: [],
    modelChoice: null,
    sessions: [],
    serverConf: null,
    runningContext: undefined,
    vram: undefined,
    notice: null,
    sessionFile: null,
    streamStarted: null,
    streamTokens: 0,
    highlight: {},
    pendingFocus: null,
  }
  let app: AppHandle = {
    redraw() {},
    exit(code = 0) {
      process.exit(code)
    },
  }
  let abort: AbortController | null = null
  let starting = false
  const redraw = () => app.redraw()
  const server = (): ServerState => state.server
  const runningModel = () => {
    const s = server()
    return s.kind === "running" ? s.model : null
  }

  const keymap = createKeymap([
    { keys: "escape", action: "stop", description: "stop generating", when: () => state.busy === "streaming" },
    { keys: "escape", action: "chat", description: "back to chat", when: () => state.view !== "chat" },
    { keys: "ctrl+s", action: "server", description: "server start/stop" },
    { keys: "ctrl+t", action: "thinking", description: "thinking on/off" },
    { keys: "ctrl+r", action: "reasoning", description: "show/hide reasoning" },
    { keys: "ctrl+n", action: "new", description: "new chat" },
    { keys: "f6", action: "chat", description: "chat" },
    { keys: "f5", action: "sessions", description: "sessions" },
    { keys: "f2", action: "models", description: "models" },
    { keys: "f3", action: "server-view", description: "server" },
    { keys: "f4", action: "settings", description: "settings" },
    { keys: "f1", action: "help", description: "help" },
    { keys: "ctrl+c", action: "quit", description: "quit" },
  ])

  // The native runtime swallows uncaught exceptions: surface them as a notice and let main.ts log them.
  function fail(where: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`${where}: ${error instanceof Error ? error.stack : error}`)
    note(`${where}: ${message}`, "error", 10000)
    try {
      deps.reportError?.(where, error)
    } catch {}
  }
  const guarded = (where: string, work: Promise<unknown>) => void work.catch((error) => fail(where, error))

  function note(text: string, tone: "info" | "error" = "info", ms = 4000) {
    state.notice = { text, tone, until: Date.now() + ms }
    redraw()
    setTimeout(redraw, ms + 50)
  }

  // ---- server ------------------------------------------------------------------------
  async function refreshServer() {
    const h = await deps.health()
    if (h.running) state.server = { kind: "running", model: h.model ?? "unknown" }
    else if (server().kind === "running") state.server = { kind: "stopped" }
    state.runningContext = h.running ? await deps.runningContext() : undefined
    redraw()
  }
  async function refreshModels() {
    state.models = await deps.listModels()
    const id = runningModel()
    if (id) state.modelChoice = state.models.find((m) => basename(m, ".gguf") === id) ?? state.modelChoice
    redraw()
  }
  async function refreshSessions() {
    state.sessions = await deps.listSessions()
    redraw()
  }
  async function startServer(model?: string) {
    if (starting || server().kind === "running") return
    starting = true
    state.server = { kind: "starting", model: model ?? null, line: "" }
    redraw()
    const code = await deps.runScript(
      "start.sh",
      model ? [model] : [],
      (line) => {
        const s = server()
        if (s.kind === "starting") {
          s.line = line
          redraw()
        }
      },
      { ENGLISH: state.english ? "1" : "0" },
    )
    starting = false
    if (code === 0) await refreshServer()
    if (server().kind !== "running") {
      state.server = { kind: "stopped" }
      if (code !== 0) note("server failed to start - see the Server view", "error", 8000)
    }
    redraw()
    if (server().kind === "running" && state.queued) {
      state.queued = false
      await generate()
    }
  }
  async function stopServer() {
    if (server().kind === "stopped" && state.busy === "idle") return
    abort?.abort()
    state.server = { kind: "stopping" }
    redraw()
    await deps.runScript("stop.sh", [])
    state.server = { kind: "stopped" }
    redraw()
  }
  async function toggleServer() {
    if (server().kind === "running") await stopServer()
    else if (server().kind === "starting") note("already starting")
    else await startServer()
  }
  async function restartServer() {
    if (server().kind !== "stopped") await stopServer()
    await startServer(state.modelChoice ?? undefined)
  }

  // ---- conversation -------------------------------------------------------------------
  async function persist(message: Message) {
    if (!state.sessionFile) {
      state.sessionFile = join(SESSIONS, `${stamp()}.jsonl`)
      note(`saving this chat to sessions/${basename(state.sessionFile)}`)
    }
    const record = message.role === "assistant" ? { ...message, pending: undefined } : message
    await deps.appendSession(state.sessionFile, record)
  }

  function history(): ChatMessage[] {
    const system: ChatMessage[] = state.systemPrompt.trim() ? [{ role: "system", content: state.systemPrompt }] : []
    return [
      ...system,
      ...state.messages
        .filter((m) => m.role === "user" || m.content.trim())
        .map((m) => ({ role: m.role, content: m.content })),
    ]
  }

  async function generate() {
    if (server().kind !== "running") {
      state.queued = true
      redraw()
      if (server().kind === "stopped") await startServer()
      return
    }
    if (state.busy === "streaming") return
    const message: Message = { role: "assistant", content: "", reasoning: "", reasoningTokens: 0, at: Date.now(), pending: true }
    state.messages.push(message)
    state.busy = "streaming"
    state.streamStarted = Date.now()
    state.streamTokens = 0
    abort = new AbortController()
    redraw()
    await deps.streamChat(history(), { thinking: state.thinking, signal: abort.signal }, {
      reasoning(delta) {
        message.reasoning += delta
        message.reasoningTokens++
        state.streamTokens++
        redraw()
      },
      content(delta) {
        message.content += delta
        state.streamTokens++
        redraw()
      },
      error(err) {
        fail("stream", err)
      },
      done(stats) {
        message.pending = false
        state.busy = "idle"
        state.streamStarted = null
        if (stats.finishReason !== "abort") message.stats = stats
        if (!message.content && !message.reasoning) state.messages.pop()
        redraw()
        if (message.content || message.reasoning) guarded("save", persist(message))
      },
    })
    abort = null
  }

  function send(raw: string) {
    const value = raw.trim()
    if (!value) return
    if (value.startsWith("/")) return command(value)
    const user: Message = { role: "user", content: value, at: Date.now() }
    state.messages.push(user)
    guarded("save", persist(user))
    guarded("send", generate())
  }

  function newChat() {
    abort?.abort()
    state.messages = []
    state.sessionFile = null
    show("chat")
    note("new chat")
  }
  function retry() {
    if (state.busy === "streaming") return
    while (state.messages.length && state.messages[state.messages.length - 1].role === "assistant") state.messages.pop()
    if (state.messages.length) guarded("retry", generate())
  }
  async function openSession(file: string) {
    if (state.busy === "streaming") abort?.abort()
    const records = await deps.readSession(file)
    // typed at the callback so each object is born as a Message (no widening of `role`, no conversion copy)
    state.messages = records.map((r): Message =>
      r.role === "user"
        ? { role: "user", content: r.content, at: r.at }
        : { role: "assistant", content: r.content, reasoning: r.reasoning ?? "", reasoningTokens: r.reasoningTokens ?? 0, at: r.at, pending: false, stats: r.stats },
    )
    state.sessionFile = file
    show("chat")
    note(`opened ${basename(file)} - replies continue in it`)
  }

  function command(value: string) {
    const match = /^\/(\w*)\s*([\s\S]*)$/.exec(value)
    const name = match?.[1] ?? ""
    const rest = (match?.[2] ?? "").trim()
    switch (name) {
      case "help":
        return show("help")
      case "new":
      case "clear":
        return newChat()
      case "retry":
        return retry()
      case "think":
        state.thinking = rest === "on" ? true : rest === "off" ? false : !state.thinking
        return note(`thinking ${state.thinking ? "on" : "off"}`)
      case "model":
      case "models":
        return show("models")
      case "server":
        if (rest === "stop") return void stopServer()
        if (rest === "start") return void startServer()
        if (rest === "restart") return void restartServer()
        return show("server")
      case "sessions":
        return show("sessions")
      case "settings":
        return show("settings")
      case "system":
        state.systemPrompt = rest || DEFAULT_SYSTEM_PROMPT
        return note(rest ? "system prompt set for this chat" : "system prompt reset")
      case "quit":
      case "exit":
        return app.exit(0)
      default:
        return note(`unknown command /${name} - /help lists them`, "error")
    }
  }

  const FOCUS: Partial<Record<View, string>> = {
    chat: "message/field",
    sessions: "session-list/content",
    models: "model-list/content",
    server: "server-list/content",
    settings: "settings-list/content",
  }
  function show(view: View, focus = false) {
    state.view = view
    if (focus) state.pendingFocus = FOCUS[view] ?? null
    if (view === "models") guarded("models", refreshModels())
    if (view === "sessions") guarded("sessions", refreshSessions())
    if (view === "server") guarded("config", loadServerConf())
    redraw()
  }

  // ---- server configuration (Server view) ---------------------------------------------
  async function loadServerConf() {
    state.serverConf = await deps.readServerConfig()
    if (!state.modelChoice && state.serverConf.model) state.modelChoice = state.serverConf.model   // what start.sh will load
    state.runningContext = await deps.runningContext()
    redraw()
  }
  async function applyPreset(preset: Preset) {
    const config: ServerConfig = {
      model: state.serverConf?.model ?? state.modelChoice ?? null,   // keep the model that is loaded or configured
      context: preset.context,
      kv: preset.kv,
      parallel: state.serverConf?.parallel ?? 1,
      extra: preset.args ?? [],
    }
    await deps.writeServerConfig(config)
    state.serverConf = config
    const sync = await deps.syncOpencodeWindow(preset.context, state.modelChoice ? basename(state.modelChoice, ".gguf") : null)
    const oc = sync
      ? ` · OpenCode window ${klabel(sync.window)}${sync.scaled ? ` (reserve ${klabel(sync.output)}, keeps ${klabel(sync.keep)})` : ""}`
      : ""
    const label = `${klabel(preset.context)} context · ${preset.kv} KV · ~${preset.vramGb} GB${oc}`
    if (sync?.scaled) note("small window: OpenCode compacts often and keeps little - 64k or more is recommended", "info", 9000)
    if (server().kind === "stopped") return note(`${label} - applies at the next start`)
    note(`${label} - restarting the server`)
    await stopServer()
    await startServer(state.modelChoice ?? undefined)
  }
  async function pickModel(path: string) {
    state.modelChoice = path
    // Remember it as the model start.sh loads by default (server.json), so it survives a new TUI or a reboot.
    const config: ServerConfig = { ...(state.serverConf ?? (await deps.readServerConfig())), model: path }
    state.serverConf = config
    guarded("config", deps.writeServerConfig(config))
    if (server().kind !== "stopped") await stopServer()
    await startServer(path)
  }

  function keys(key: Key): boolean {
    switch (keymap.handle(key)) {
      case "quit":
        app.exit(0)
        return true
      case "stop":
        abort?.abort()
        return true
      case "chat":
        show("chat", true)
        return true
      case "sessions":
        show("sessions", true)
        return true
      case "models":
        show("models", true)
        return true
      case "server-view":
        show("server", true)
        return true
      case "settings":
        show("settings", true)
        return true
      case "help":
        show("help", true)
        return true
      case "thinking":
        state.thinking = !state.thinking
        redraw()
        return true
      case "reasoning":
        state.showReasoning = !state.showReasoning
        redraw()
        return true
      case "new":
        newChat()
        redraw()
        return true
      case "server":
        guarded("server", toggleServer())
        return true
      default:
        return false
    }
  }

  // ---- view ---------------------------------------------------------------------------
  let markdown: ReturnType<typeof createMarkdown> | null = null
  const SIDEBAR = 26
  const bgFix = new Map<number, number>()

  /** Cells whose style falls back to the terminal's default background get the app background instead. */
  function fixBackground(frame: Frame) {
    const cells = frame.cells
    const styles = frame.styles
    const table = styles as unknown as { foregrounds: number[]; backgrounds: number[]; attributes: number[] }
    const toColor = (packed: number): StyleInput["fg"] =>
      packed === -1 ? "default" : packed & 0x1000000 ? `#${(packed & 0xffffff).toString(16).padStart(6, "0")}` : packed
    for (let i = 0; i < cells.styles.length; i++) {
      const id = cells.styles[i]
      if (table.backgrounds[id] !== -1) continue
      let fixed = bgFix.get(id)
      if (fixed === undefined) {
        const a = table.attributes[id]
        fixed = styles.style({
          fg: toColor(table.foregrounds[id]),
          bg: palette.bg,
          bold: !!(a & 1),
          dim: !!(a & 2),
          italic: !!(a & 4),
          underline: !!(a & 8),
          inverse: !!(a & 16),
          strikethrough: !!(a & 32),
        })
        bgFix.set(id, fixed)
      }
      cells.styles[i] = fixed
    }
  }

  function view(frame: Frame) {
    markdown ??= createMarkdown(frame.styles, frame.theme)
    const W = frame.rect.columns
    const H = frame.rect.rows
    paint(frame, frame.rect, surface.app)
    const sidebarW = W >= 80 ? SIDEBAR : 0
    const [header, body, status] = split(frame.rect, "rows", [1, -1, 1])
    const [side, main] = split(body, "columns", sidebarW ? [sidebarW, -1] : [0, -1], 0)

    drawHeader(frame, header)
    drawStatus(frame, status)
    if (sidebarW) drawSidebar(frame, side)
    const inner = { ...main, x: main.x + 1, columns: Math.max(10, main.columns - 2) }
    switch (state.view) {
      case "chat":
        drawChat(frame, inner)
        break
      case "sessions":
        drawSessions(frame, inner)
        break
      case "models":
        drawModels(frame, inner)
        break
      case "server":
        drawServer(frame, inner)
        break
      case "settings":
        drawSettings(frame, inner)
        break
      case "help":
        drawHelpView(frame, inner)
        break
    }
    fixBackground(frame)
    if (state.pendingFocus) {
      frame.focus(state.pendingFocus)
      state.pendingFocus = null
    }
  }

  const onPanel = (frame: Frame, surfaceStyle: StyleInput) => (role: StyleInput) => frame.styles.style(mergeStyles(surfaceStyle, role))
  const styleOf = (frame: Frame, input: StyleInput) => frame.styles.style(input)

  function drawHeader(frame: Frame, rect: Rect) {
    paint(frame, rect, surface.sidebar)
    const on = onPanel(frame, surface.sidebar)
    let x = text(frame, rect.x + 1, rect.y, "◆", on({ fg: palette.green, bold: true }))
    x = text(frame, x, rect.y, ` ${basename(DOJO)}`, on({ fg: palette.fg, bold: true }))
    x = text(frame, x, rect.y, "  /  ", on(frame.theme.muted))
    const title = VIEWS.find((v) => v.id === state.view)?.label ?? "Chat"
    text(frame, x, rect.y, title, on({ fg: palette.aqua, bold: true }), rect)

    // in priority order, least important first: the ones at the front are the first to go on a narrow terminal
    const pills: { text: string; style: number; priority: number }[] = []
    const s = server()
    if (s.kind === "running") pills.push({ text: `● ${truncate(s.model, 28)}`, style: on({ fg: palette.green }), priority: 100 })
    else if (s.kind === "starting") pills.push({ text: "● starting…", style: on({ fg: palette.orange }), priority: 100 })
    else if (s.kind === "stopping") pills.push({ text: "● stopping…", style: on({ fg: palette.orange }), priority: 100 })
    else pills.push({ text: "○ server stopped", style: on({ fg: palette.pink }), priority: 100 })
    if (state.serverConf) {
      const inRam = state.serverConf.extra.includes("--no-kv-offload") ? " RAM" : ""
      pills.push({ text: `${klabel(state.runningContext ?? state.serverConf.context)} ${state.serverConf.kv}${inRam}`, style: on(frame.theme.muted), priority: 60 })
    }
    if (state.vram !== undefined) pills.push({ text: `${(state.vram / 1024).toFixed(1)} GB`, style: on(frame.theme.muted), priority: 40 })
    if (state.busy === "streaming" && state.streamStarted) {
      const seconds = (Date.now() - state.streamStarted) / 1000
      pills.push({ text: `▮ ${(state.streamTokens / Math.max(seconds, 0.05)).toFixed(0)} tok/s`, style: on({ fg: palette.green, bold: true }), priority: 90 })
    }
    pills.push({ text: `thinking ${state.thinking ? "on" : "off"}`, style: on(state.thinking ? { fg: palette.purple } : frame.theme.muted), priority: 20 })
    pills.sort((a, b) => a.priority - b.priority)
    const titleEnd = x + widthOf(title) + 2
    let rx = rect.x + rect.columns - 1
    for (const pill of pills.reverse()) {
      rx -= widthOf(pill.text) + 2
      if (rx < titleEnd) break // narrow terminal: the least important pills go first
      paint(frame, { x: rx, y: rect.y, columns: widthOf(pill.text) + 2, rows: 1 }, surface.raised)
      text(frame, rx + 1, rect.y, pill.text, pill.style, rect)
      rx -= 1
    }
  }

  function drawStatus(frame: Frame, rect: Rect) {
    paint(frame, rect, surface.sidebar)
    const on = onPanel(frame, surface.sidebar)
    const notice = state.notice && state.notice.until > Date.now() ? state.notice : null
    if (notice) {
      const dot = notice.tone === "error" ? palette.pink : palette.orange
      text(frame, rect.x + 1, rect.y, "●", on({ fg: dot }), rect)
      text(frame, rect.x + 3, rect.y, truncate(notice.text, rect.columns - 4), on({ fg: palette.fg }), rect)
      return
    }
    drawHelp(frame, { ...rect, x: rect.x + 1, columns: rect.columns - 1 }, keymap.help(), { style: mergeStyles(surface.sidebar, frame.theme.muted) })
  }

  function drawSidebar(frame: Frame, rect: Rect) {
    paint(frame, rect, surface.sidebar)
    const on = onPanel(frame, surface.sidebar)
    const s = server()
    // "<base>-Q6_K", "<base>.Q6_K", "<base>-IQ4_XS", "<base>-UD-Q6_K_XL", "<base>-BF16" all -> "<size> <quant>", e.g. "4B Q6_K"
    const shortModel = (m: string) => {
      const name = basename(m, ".gguf")
      const base = name.replace(/[-.](?:ud-)?(?:iq|q)\d\w*$/i, "").replace(/[-.]bf?16$/i, "")
      const quant = name.slice(base.length).replace(/^[-.]/, "")
      const size = (base.match(/\d+(?:\.\d+)?B/i) ?? [])[0] ?? base.split("-")[0]
      return `${size} ${quant}`.trim()
    }
    const info: Record<View, string> = {
      chat: `${state.messages.length} msgs`,
      sessions: `${state.sessions.length} saved`,
      models: state.modelChoice ? shortModel(state.modelChoice) : "default",
      server: s.kind === "running" ? "running" : s.kind === "starting" ? "starting…" : "stopped",
      settings: `think ${state.thinking ? "on" : "off"}`,
      help: "",
    }
    const items = VIEWS.map((v) => ({
      value: v.id,
      label: `${v.label.padEnd(9)} ${v.key.padEnd(3)} ${truncate(info[v.id], 10)}`,
    }))
    text(frame, rect.x + 1, rect.y, "MENU", on({ fg: palette.muted, bold: true }), rect)
    text(frame, rect.x + 1, rect.y + rect.rows - 1, "tab: menu · esc: chat", on(frame.theme.muted), rect)
    Listbox.Root(
      frame,
      {
        id: "nav",
        label: "Menu",
        items,
        value: state.view,
        activation: "automatic",
        tabIndex: 1,
        theme: { surface: { bg: palette.sidebar, fg: palette.fg }, highlight: { bg: palette.raised, fg: palette.fg } },
        onValueChange: (v) => {
          if (v !== state.view) show(v as View)
        },
      },
      (root) => Listbox.Content(root, { x: rect.x, y: rect.y + 2, columns: rect.columns, rows: rect.rows - 4 }),
    )
  }

  // ---- chat view ----------------------------------------------------------------------
  function drawChat(frame: Frame, rect: Rect) {
    const on = onPanel(frame, surface.app)
    const [head, body] = split(rect, "rows", [1, -1])
    const session = state.sessionFile ? basename(state.sessionFile) : "not saved yet"
    text(frame, head.x, head.y, "Conversation", on({ fg: palette.aqua, bold: true }), head)
    text(frame, head.x + head.columns - widthOf(session) - 1, head.y, session, on(frame.theme.muted), head)

    const base = frame.styles.style({ fg: palette.fg, bg: palette.bg })
    const accent = on({ fg: palette.pink, bold: true })
    const heading = on({ fg: palette.green, bold: true })
    const thinking = on({ fg: palette.purple, italic: true })
    const muted = on(frame.theme.muted)
    const line = (...spans: { text: string; style: number }[]): Line => spans
    const plain = (value: string, style: number): Line[] => wrap(value, rect.columns - 2).map((l) => [{ text: l, style }])
    const lines: Line[] = []
    for (const m of state.messages) {
      if (m.role === "user") {
        lines.push(line({ text: "❯ you", style: accent }), ...plain(m.content, base), [])
        continue
      }
      const showThinking = m.reasoning && (m.pending || state.showReasoning)
      if (showThinking) {
        const head = m.pending ? "thinking…" : `thought · ${m.reasoningTokens} tok`
        lines.push(line({ text: `◇ ${head}`, style: muted }), ...plain(m.reasoning.trimEnd(), thinking), [])
      }
      const stats = !m.pending && m.stats
        ? `  ${m.stats.predictedPerSecond?.toFixed(0) ?? "?"} tok/s${m.stats.predictedTokens ? ` · ${m.stats.predictedTokens} tok` : ""}`
        : ""
      lines.push(line({ text: "◆ assistant", style: m.pending ? on({ fg: palette.green }) : heading }, { text: stats, style: muted }))
      if (m.content || m.pending) lines.push(...markdown!.lines(m.content + (m.pending ? "▍" : ""), rect.columns - 2))
      if (!m.pending && m.stats?.finishReason === "abort") lines.push(line({ text: "(stopped)", style: muted }))
      lines.push([])
    }
    Textarea.Root(
      frame,
      {
        id: "message",
        label: "Message",
        value: state.draft,
        placeholder: "Write a message · enter sends · shift+enter is a new line · /help",
        autoFocus: true,
        tabIndex: 0,
        theme: { surface: { bg: palette.bg, fg: palette.fg } },
        onValueChange: (value) => {
          state.draft = value
        },
        onSubmit: (value) => {
          state.draft = ""
          try {
            send(value)
          } catch (error) {
            fail("submit", error)
          }
          frame.redraw()
        },
      },
      (root) => {
        const inputColumns = Math.max(10, rect.columns - 2)
        const inputRows = Math.min(8, Math.max(1, root.api.rows(inputColumns)))
        const [transcript, box] = split(body, "rows", [-1, inputRows + 2])
        const inner = drawBox(frame.cells, box, {
          border: "rounded",
          style: on(frame.theme.border),
          title: " Message ",
          titleStyle: muted,
        })
        Textarea.Field(root, inner)
        if (state.messages.length === 0) {
          const welcome: Line[] = [
            line({ text: "", style: base }),
            line({ text: "Start a conversation", style: heading }),
            line({ text: `Thinking is ${state.thinking ? "on" : "off"} (ctrl+t) · English template ${state.english ? "on" : "off"} (Qwen3.5, f4).`, style: muted }),
            line({ text: "Tab reaches the menu · f1 help · /help lists commands", style: muted }),
          ]
          ScrollArea.Root(frame, { id: "transcript", label: "Transcript", total: welcome.length, stickToEnd: true }, (area) =>
            ScrollArea.Viewport(area, { ...transcript, x: transcript.x + 1, columns: transcript.columns - 1 }, (viewport) =>
              drawLines(frame, { ...viewport.rect, y: viewport.rect.y + Math.max(1, Math.floor(viewport.rect.rows / 2) - 2) }, welcome, 0),
            ),
          )
          return
        }
        ScrollArea.Root(
          frame,
          { id: "transcript", label: "Transcript", total: lines.length, stickToEnd: true },
          (area) =>
            ScrollArea.Viewport(area, { ...transcript, x: transcript.x + 1, columns: transcript.columns - 1 }, (viewport) =>
              drawLines(frame, viewport.rect, lines, viewport.api.offset()),
            ),
        )
      },
    )
  }

  // ---- list views -----------------------------------------------------------------------
  function viewHeader(frame: Frame, rect: Rect, title: string, right: string) {
    const on = onPanel(frame, surface.app)
    text(frame, rect.x, rect.y, title, on({ fg: palette.aqua, bold: true }), rect)
    text(frame, rect.x + rect.columns - widthOf(right) - 1, rect.y, right, on(frame.theme.muted), rect)
  }

  function drawSessions(frame: Frame, rect: Rect) {
    const on = onPanel(frame, surface.app)
    const [head, body] = split(rect, "rows", [1, -1])
    viewHeader(frame, head, "Sessions", `${state.sessions.length} saved · enter opens`)
    const current = state.sessions.find((s) => s.file === state.sessionFile)
    // built with the marker in place rather than mutated afterwards
    const items = state.sessions.map((s) => ({
      value: s.file,
      label: `${s === current ? "● " : "  "}${new Date(s.modified).toLocaleString()}  ${String(s.messages).padStart(3)} msg  ${truncate(s.title, Math.max(10, rect.columns - 46))}`,
    }))
    const [list, details] = split(body, "rows", [-1, 3])
    const picked = state.sessions.find((s) => s.file === state.highlight["session-list"]) ?? current
    Listbox.Root(
      frame,
      {
        id: "session-list",
        label: "Sessions",
        items,
        value: current?.file ?? "",
        onHighlight: (v) => {
          state.highlight["session-list"] = v
          redraw()
        },
        onValueChange: (v) => guarded("session", openSession(v)),
      },
      (root) => Listbox.Content(root, list),
    )
    if (picked) {
      text(frame, details.x, details.y + 1, truncate(`${basename(picked.file)} · ${picked.messages} messages · ${SESSIONS}`, details.columns), on(frame.theme.muted), details)
    }
  }

  function drawModels(frame: Frame, rect: Rect) {
    const on = onPanel(frame, surface.app)
    const [head, body] = split(rect, "rows", [1, -1])
    viewHeader(frame, head, "Models", "enter loads (restarts the server)")
    const running = state.modelChoice
    const items = state.models.map((m) => ({ value: m, label: `${m === running ? "● " : "  "}${m}` }))
    const [list, details] = split(body, "rows", [-1, 3])
    const hovered = state.highlight["model-list"]
    const picked = hovered && state.models.includes(hovered) ? hovered : running
    Listbox.Root(
      frame,
      {
        id: "model-list",
        label: "Model",
        items,
        value: running ?? "",
        onHighlight: (v) => {
          state.highlight["model-list"] = v
          redraw()
        },
        onValueChange: (v) => guarded("model", pickModel(v)),
      },
      (root) => Listbox.Content(root, list),
    )
    if (picked) {
      const name = basename(picked, ".gguf")
      text(frame, details.x, details.y + 1, truncate(`${name} · ${picked}`, details.columns), on(frame.theme.muted), details)
      text(frame, details.x, details.y + 2, picked === running ? "current" : "loads with the context and KV cache from the Server view", on({ fg: picked === running ? palette.green : palette.muted }), details)
    }
  }

  function drawServer(frame: Frame, rect: Rect) {
    const on = onPanel(frame, surface.app)
    const s = server()
    const [head, info, body] = split(rect, "rows", [1, 5, -1])
    viewHeader(frame, head, "Server", "enter applies")
    const conf = state.serverConf
    const rows = [
      ["status", s.kind, s.kind === "running" ? palette.green : palette.orange],
      ["model", s.kind === "running" ? s.model : s.kind === "starting" ? `starting ${s.line}` : state.modelChoice ? `${basename(state.modelChoice, ".gguf")} (next start)` : "none", palette.fg],
      ["context", state.runningContext ? `${state.runningContext} on the server` : "not running", palette.fg],
      ["config", conf ? `${klabel(conf.context)} · ${conf.kv} · ${conf.parallel} slot${conf.parallel === 1 ? "" : "s"}${conf.extra.length ? ` · ${conf.extra.join(" ")}` : ""}  (server.json)` : "unknown", palette.fg],
      ["memory", state.vram !== undefined ? `${(state.vram / 1024).toFixed(1)} GB VRAM in use` : "VRAM unknown", palette.fg],
    ] as const
    rows.forEach(([k, v, color], i) => {
      text(frame, info.x, info.y + i, k.padEnd(10), on(frame.theme.muted), info)
      text(frame, info.x + 10, info.y + i, truncate(String(v), info.columns - 10), on({ fg: color }), info)
    })
    const toggle = s.kind === "running" || s.kind === "starting" ? "■  Stop server" : "▶  Start server"
    const items = [
      { value: "toggle", label: toggle },
      { value: "restart", label: "↻  Restart server" },
      ...PRESETS.map((p) => ({
        value: p.id,
        label: `${p.context === conf?.context && p.kv === conf.kv ? "● " : "  "}${klabel(p.context)} · ${p.kv} KV · ${p.vramGb.toFixed(1)} GB${p.note ? `  (${p.note})` : ""}`,
      })),
    ]
    const [list, details] = split(body, "rows", [-1, 2])
    const picked = PRESETS.find((p) => p.id === state.highlight["server-list"])
    Listbox.Root(
      frame,
      {
        id: "server-list",
        label: "Server",
        items,
        value: "",
        onHighlight: (v) => {
          state.highlight["server-list"] = v
          redraw()
        },
        onValueChange: (v) => {
          const preset = PRESETS.find((p) => p.id === v)
          if (preset) return guarded("config", applyPreset(preset))
          if (v === "toggle") return guarded("server", toggleServer())
          if (v === "restart") return guarded("server", restartServer())
        },
      },
      (root) => Listbox.Content(root, list),
    )
    if (picked) {
      text(frame, details.x, details.y + 1, truncate(`${picked.context} tokens · ${picked.kv} KV cache · ~${picked.vramGb} GB VRAM · ${picked.note}`, details.columns), on(frame.theme.muted), details)
    }
  }

  function drawSettings(frame: Frame, rect: Rect) {
    const on = onPanel(frame, surface.app)
    const [head, body] = split(rect, "rows", [1, -1])
    viewHeader(frame, head, "Settings", "enter toggles")
    const onOff = (v: boolean) => (v ? "[on]" : "[off]")
    const items = [
      { value: "thinking", label: `Thinking for requests        ${onOff(state.thinking)}   ctrl+t` },
      { value: "reasoning", label: `Show reasoning of answers    ${onOff(state.showReasoning)}   ctrl+r` },
      { value: "english", label: `Force English replies         ${onOff(state.english)}   (server template, next start)` },
    ].map((it) => ({ ...it, label: it.label.replace(/\[(on|off)\]/, (m) => (m === "[on]" ? "● on " : "○ off")) }))
    const [list, , prompt] = split(body, "rows", [5, 1, -1])
    Listbox.Root(
      frame,
      {
        id: "settings-list",
        label: "Settings",
        items,
        value: "",
        onValueChange: (v) => {
          if (v === "thinking") state.thinking = !state.thinking
          if (v === "reasoning") state.showReasoning = !state.showReasoning
          if (v === "english") {
            state.english = !state.english
            note(`English template ${state.english ? "on" : "off"} - applies at the next server start`)
          }
          redraw()
        },
      },
      (root) => Listbox.Content(root, list),
    )
    text(frame, prompt.x, prompt.y, "System prompt", on(frame.theme.muted), prompt)
    Input.Root(
      frame,
      { id: "system-prompt", label: "System prompt", value: state.systemPrompt, placeholder: DEFAULT_SYSTEM_PROMPT, onValueChange: (v) => (state.systemPrompt = v) },
      (root) => Input.Field(root, { x: prompt.x, y: prompt.y + 1, columns: prompt.columns, rows: 1 }),
    )
  }

  function drawHelpView(frame: Frame, rect: Rect) {
    const on = onPanel(frame, surface.app)
    const [head, body] = split(rect, "rows", [1, -1])
    viewHeader(frame, head, "Help", `${DOJO}`)
    let y = body.y
    text(frame, body.x, y++, "Keys", on({ fg: palette.aqua, bold: true }), body)
    for (const h of keymap.help()) text(frame, body.x + 1, y++, `${h.keys.join(", ").padEnd(10)} ${h.description}`, on(frame.theme.muted), body)
    y++
    text(frame, body.x, y++, "Commands", on({ fg: palette.aqua, bold: true }), body)
    for (const c of [
      "/help              this view",
      "/new               start a new chat (the old one stays in sessions/)",
      "/retry             answer the last question again",
      "/think on|off      thinking for the next answers",
      "/model             pick a GGUF from models/",
      "/server start|stop|restart",
      "/system <text>     set the system prompt (empty resets it)",
      "/quit              leave (the server keeps running; stop.sh stops it)",
    ])
      text(frame, body.x + 1, y++, c, on(frame.theme.muted), body)
    y++
    text(frame, body.x, y++, `models:   ${DOJO}/models`, on(frame.theme.muted), body)
    text(frame, body.x, y++, `sessions: ${SESSIONS}`, on(frame.theme.muted), body)
    text(frame, body.x, y++, `server:   ${DOJO}/server.json (context, KV cache, slots)`, on(frame.theme.muted), body)
  }

  // ---- lifecycle ----------------------------------------------------------------------
  function attach(a: AppHandle) {
    app = a
  }
  async function init(options: { poll?: boolean } = {}) {
    await refreshServer()
    await refreshModels()
    await loadServerConf()
    state.vram = await deps.vramUsedMiB()
    if (options.poll === false) return
    for (;;) {
      const used = await deps.vramUsedMiB()
      if (used !== state.vram) {
        state.vram = used
        redraw()
      }
      await sleep(2000)
    }
  }

  return {
    state,
    view,
    keys,
    attach,
    init,
    actions: { send, generate, startServer, stopServer, toggleServer, restartServer, pickModel, applyPreset, openSession, newChat, retry, command, refreshModels, show },
  }
}
