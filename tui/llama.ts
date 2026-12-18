// llama.ts - talks to the llama.cpp server in the parent folder (start.sh / stop.sh / models / server.json).
// Everything here is injectable into the UI (app.ts), so the UI can be rendered and tested headlessly.
import { execFile, spawn } from "node:child_process"
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** The folder that holds start.sh, models/, server.json: the chat launcher exports DOJO; run directly, it is the parent of tui/. */
export const DOJO = process.env.DOJO ?? resolve(fileURLToPath(new URL("..", import.meta.url)))
export const PORT = Number(process.env.PORT ?? 8085)
export const BASE = `http://127.0.0.1:${PORT}`
export const SESSIONS = join(DOJO, "sessions")

export type ServerState =
  | { kind: "stopped" }
  | { kind: "starting"; model: string | null; line: string }
  | { kind: "stopping" }
  | { kind: "running"; model: string }

export interface Health {
  running: boolean
  model?: string
}

export async function health(): Promise<Health> {
  try {
    const home = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(800) })
    if (!home.ok) return { running: false }
    const models = await fetch(`${BASE}/v1/models`, { signal: AbortSignal.timeout(800) }).then((r) => r.json() as Promise<any>)
    return { running: true, model: models?.data?.[0]?.id }
  } catch {
    return { running: false }
  }
}

export async function vramUsedMiB(): Promise<number | undefined> {
  return new Promise((resolve) =>
    execFile(
      "nvidia-smi",
      ["--query-gpu=memory.used", "--format=csv,noheader,nounits"],
      { timeout: 5000 },
      (err, out) => {
        const n = Number((out ?? "").trim().split("\n")[0])
        resolve(err || !Number.isFinite(n) ? undefined : n)
      },
    ),
  )
}

/** Every GGUF under models/, as paths relative to the dojo folder, sorted. */
export async function listModels(): Promise<string[]> {
  const root = join(DOJO, "models")
  const out: string[] = []
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile() && entry.name.endsWith(".gguf")) out.push(full.slice(DOJO.length + 1))
    }
  }
  await walk(root)
  return out.sort()
}

/** Runs start.sh / stop.sh, streaming their output lines to `onLine`; resolves with the exit code. */
export function runScript(
  name: "start.sh" | "stop.sh",
  args: string[],
  onLine?: (line: string) => void,
  env: Record<string, string> = {},
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(join(DOJO, name), args, { cwd: DOJO, env: { ...process.env, PORT: String(PORT), ...env } })
    let buffer = ""
    const take = (chunk: Buffer) => {
      buffer += chunk.toString()
      let i: number
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i).trim()
        buffer = buffer.slice(i + 1)
        if (line) onLine?.(line)
      }
    }
    child.stdout.on("data", take)
    child.stderr.on("data", take)
    child.on("error", (err) => onLine?.(err.message))
    child.on("close", (code) => {
      if (buffer.trim()) onLine?.(buffer.trim())
      resolve(code ?? 1)
    })
  })
}

export interface ChatMessage {
  role: "system" | "user" | "assistant"
  content: string
}

export interface StreamStats {
  finishReason: string | null
  predictedTokens?: number
  predictedPerSecond?: number
  promptTokens?: number
  promptPerSecond?: number
  elapsedMs: number
}

export interface StreamOptions {
  thinking: boolean
  signal: AbortSignal
  maxTokens?: number
  temperature?: number
}

export interface StreamHandlers {
  reasoning(delta: string): void
  content(delta: string): void
  done(stats: StreamStats): void
  error(error: Error): void
}

/** Streams one chat completion (server-sent events); `done` is always called last. */
export async function streamChat(messages: ChatMessage[], options: StreamOptions, handlers: StreamHandlers): Promise<void> {
  const started = Date.now()
  // Collected into plain variables and built into ONE object, once, in one literal: the native build then
  // enumerates the keys in the same order as Node, and nothing mutates the object after it is created.
  let finishReason: string | null = null
  let predictedTokens: number | undefined
  let predictedPerSecond: number | undefined
  let promptTokens: number | undefined
  let promptPerSecond: number | undefined
  const finish = () =>
    handlers.done({ finishReason, predictedTokens, predictedPerSecond, promptTokens, promptPerSecond, elapsedMs: Date.now() - started })
  let response: Response
  try {
    response = await fetch(`${BASE}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: options.signal,
      body: JSON.stringify({
        // llama-server ignores the name when it has one model loaded; the id is what /v1/models reports
        model: "local",
        messages,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: options.maxTokens ?? 8192,
        temperature: options.temperature ?? 0.7,
        chat_template_kwargs: { enable_thinking: options.thinking },
      }),
    })
  } catch (err) {
    if (options.signal.aborted) {
      finishReason = "abort"
      finish()
      return
    }
    throw err
  }
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => "")
    handlers.error(new Error(`HTTP ${response.status}: ${body.slice(0, 300)}`))
    finish()
    return
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const onLine = (raw: string) => {
    if (!raw.startsWith("data:")) return
    const data = raw.slice(5).trim()
    if (!data || data === "[DONE]") return
    let event: any
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    const choice = event.choices?.[0]
    const delta = choice?.delta
    if (delta?.reasoning_content) handlers.reasoning(delta.reasoning_content)
    if (delta?.content) handlers.content(delta.content)
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const t = event.timings
    if (t) {
      predictedTokens = t.predicted_n
      predictedPerSecond = t.predicted_per_second
      promptTokens = t.prompt_n
      promptPerSecond = t.prompt_per_second
    }
    if (event.usage) {
      predictedTokens ??= event.usage.completion_tokens
      promptTokens ??= event.usage.prompt_tokens
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let i: number
      while ((i = buffer.indexOf("\n")) >= 0) {
        onLine(buffer.slice(0, i).replace(/\r$/, ""))
        buffer = buffer.slice(i + 1)
      }
    }
    if (buffer.trim()) onLine(buffer.trim())
  } catch (err) {
    if (options.signal.aborted) finishReason = "abort"
    else handlers.error(err instanceof Error ? err : new Error(String(err)))
  }
  finish()
}

/** Conversations are appended, one JSON object per line, to sessions/<timestamp>.jsonl in the dojo folder. */
export async function appendSession(file: string, record: unknown): Promise<void> {
  await mkdir(SESSIONS, { recursive: true })
  await appendFile(file, JSON.stringify(record) + "\n")
}

// ---- server configuration: model, context size, KV cache type, slots --------------------------
export const SERVER_CONF = join(DOJO, "server.json")
export const OPENCODE_CONF = join(homedir(), ".config", "opencode", "opencode.json")
/** The provider in opencode.json that points at this server (README, "OpenCode"); every model under it uses it. */
export const OPENCODE_PROVIDER = "llama-local"

export interface ServerConfig {
  /** The GGUF start.sh loads by default: a path relative to the folder, or null for "the only one under models/". */
  model: string | null
  context: number
  kv: string
  parallel: number
  /** extra llama-server flags a preset needs, such as --no-kv-offload */
  extra: string[]
}

export const DEFAULT_SERVER: ServerConfig = { model: null, context: 65536, kv: "q8_0", parallel: 1, extra: [] }

export interface Preset {
  id: string
  context: number
  kv: string
  /** VRAM in GiB, measured on an 8 GB GPU with a 4B model at Q6_K and one slot; a bigger model needs more. */
  vramGb: number
  note: string
  /** extra llama-server flags this preset needs */
  args?: string[]
}

/** Context and KV cache presets. The VRAM figures are for a 4B model at Q6_K on an 8 GB card: f16 up to 96k,
 * q8_0 up to 160k (192k runs out), q4_0 up to 262k. */
export const PRESETS: Preset[] = [
  { id: "32k-q8", context: 32768, kv: "q8_0", vramGb: 4.3, note: "leaves room for another app on the GPU" },
  { id: "64k-q8", context: 65536, kv: "q8_0", vramGb: 4.9, note: "default" },
  { id: "128k-q8", context: 131072, kv: "q8_0", vramGb: 6.2, note: "" },
  { id: "160k-q8", context: 163840, kv: "q8_0", vramGb: 6.9, note: "largest with the near-lossless cache" },
  { id: "96k-f16", context: 98304, kv: "f16", vramGb: 6.6, note: "exact cache" },
  { id: "192k-q4", context: 196608, kv: "q4_0", vramGb: 6.1, note: "q4_0 loses some quality at long range" },
  { id: "262k-q4", context: 262144, kv: "q4_0", vramGb: 7.0, note: "the model's maximum; tight on 8 GB" },
  {
    id: "262k-ram",
    context: 262144,
    kv: "f16",
    vramGb: 5.3,
    note: "KV in RAM, exact cache, slow: 4-9 tok/s",
    args: ["--no-kv-offload"],
  },
]

export async function readServerConfig(): Promise<ServerConfig> {
  try {
    const c = JSON.parse(await readFile(SERVER_CONF, "utf8"))
    return {
      model: typeof c.model === "string" && c.model.trim() ? c.model.trim() : null,
      context: Number(c.context) || DEFAULT_SERVER.context,
      kv: typeof c.kv === "string" ? c.kv : DEFAULT_SERVER.kv,
      parallel: Number(c.parallel) || DEFAULT_SERVER.parallel,
      extra: Array.isArray(c.extra) ? c.extra.filter((a: unknown): a is string => typeof a === "string") : [],
    }
  } catch {
    return { ...DEFAULT_SERVER }
  }
}

export async function writeServerConfig(config: ServerConfig): Promise<void> {
  await writeFile(SERVER_CONF, JSON.stringify(config, null, 2) + "\n")
}

export interface OpencodeSync {
  /** The window OpenCode was told: limit.context. */
  window: number
  /** limit.output, the reserve OpenCode keeps for each answer. */
  output: number
  /** compaction.keep.tokens, the recent conversation OpenCode keeps verbatim beside a summary. */
  keep: number
  /** True when output/keep were scaled down for a small window instead of OpenCode's defaults. */
  scaled: boolean
}

export const OPENCODE_KEEP_DEFAULT = 15000
export const OPENCODE_OUTPUT_DEFAULT = 8192

/**
 * OpenCode's own system prompt and tool definitions cost ~7.6k tokens, and after a compaction it keeps a tail
 * of keep.tokens beside the summary. If that total is already near the compaction trigger (window - output
 * reserve) the next step compacts again, and a small model handed the same summary repeats its last output:
 * a compaction loop. Below a 40k window the reserve and the tail are scaled to fit.
 */
export function opencodeSettingsFor(window: number): { output: number; keep: number; scaled: boolean } {
  if (window >= 40960) return { output: OPENCODE_OUTPUT_DEFAULT, keep: OPENCODE_KEEP_DEFAULT, scaled: false }
  return { output: 4096, keep: Math.max(3000, Math.min(OPENCODE_KEEP_DEFAULT, Math.round((window - 16384) / 2))), scaled: true }
}

/**
 * OpenCode must compact below the server's real context: its summary requests carry the whole conversation
 * plus a reserve, and its token estimate runs a little low. Sets the model's limit.context in opencode.json to
 * the server context minus a 12% (at least 16k) margin, never below 24k, and scales limit.output and
 * compaction.keep.tokens to the window (see opencodeSettingsFor). The entry edited is the one for `modelId`
 * (the loaded GGUF's name) under the llama-local provider, or the provider's only model when there is no such
 * entry. Returns what was set, or null when there is nothing to sync.
 */
export async function syncOpencodeWindow(context: number, modelId?: string | null): Promise<OpencodeSync | null> {
  try {
    const raw = await readFile(OPENCODE_CONF, "utf8")
    const config = JSON.parse(raw)
    const models: Record<string, any> | undefined = config?.providers?.[OPENCODE_PROVIDER]?.models
    const only = models && Object.keys(models).length === 1 ? models[Object.keys(models)[0]] : undefined
    const model = (modelId && models?.[modelId]) || only
    if (!model) return null
    const window = Math.min(context - 8192, Math.max(24576, context - Math.max(16384, Math.round(context * 0.12))))
    const settings = opencodeSettingsFor(window)
    model.limit = { ...(model.limit ?? {}), context: window, output: settings.output }
    config.compaction = {
      ...(config.compaction ?? {}),
      auto: true,
      keep: { tokens: settings.keep },
    }
    await writeFile(OPENCODE_CONF, JSON.stringify(config, null, 2) + "\n")
    return { window, ...settings }
  } catch {
    return null
  }
}

/** The context the running server was actually started with (what /props reports). */
export async function runningContext(): Promise<number | undefined> {
  try {
    const props: unknown = await (await fetch(`${BASE}/props`, { signal: AbortSignal.timeout(800) })).json()
    const settings = (props as { default_generation_settings?: { n_ctx?: number } } | null)?.default_generation_settings
    const n = settings?.n_ctx
    return typeof n === "number" ? n : undefined
  } catch {
    return undefined
  }
}

// ---- saved sessions -----------------------------------------------------------------------
export interface SessionInfo {
  file: string
  modified: number
  messages: number
  title: string
}

/** Every saved conversation, newest first. */
export async function listSessions(): Promise<SessionInfo[]> {
  const entries = await readdir(SESSIONS, { withFileTypes: true }).catch(() => [])
  const out: SessionInfo[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue
    const file = join(SESSIONS, entry.name)
    try {
      const text = await readFile(file, "utf8")
      const records = text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as { role?: string; content?: string })
      const first = records.find((r) => r.role === "user")?.content?.trim() ?? ""
      const info = await stat(file)
      out.push({ file, modified: info.mtimeMs, messages: records.length, title: first.replace(/\s+/g, " ").slice(0, 80) })
    } catch {
      // a half-written line is not worth a crash
    }
  }
  return out.sort((a, b) => b.modified - a.modified)
}

export interface SessionRecord {
  role: "user" | "assistant"
  content: string
  reasoning?: string
  reasoningTokens?: number
  at: number
  stats?: StreamStats
}

export async function readSession(file: string): Promise<SessionRecord[]> {
  const text = await readFile(file, "utf8")
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as SessionRecord)
    .filter((r) => (r.role === "user" || r.role === "assistant") && typeof r.content === "string")
}
