// snapshot.ts - renders the UI with no terminal, in truecolor like a real one. `node snapshot.ts` uses a fake
// server; `node snapshot.ts live` runs the same screens against the real one (start it with ../start.sh).
import { createTestApp } from "tui"
import { join } from "node:path"
import { createChat, type Deps, theme } from "./app.ts"
import * as llama from "./llama.ts"

const live = process.argv.includes("live")
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const fake: Deps = {
  health: async () => ({ running: true, model: "Qwen3.5-4B-Q6_K" }),
  listModels: async () => [
    "models/unsloth/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q6_K.gguf",
    "models/Qwen/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf",
  ],
  listSessions: async () => [
    { file: join(llama.SESSIONS, "20261218-113045.jsonl"), modified: Date.now() - 3600_000, messages: 6, title: "Reply with exactly: FINAL_OK" },
    { file: join(llama.SESSIONS, "20261218-111727.jsonl"), modified: Date.now() - 86400_000, messages: 2, title: "What is a KV cache? Answer briefly." },
  ],
  readSession: async () => [],
  runScript: async (name) => {
    console.log(`  (fake ${name})`)
    return 0
  },
  streamChat: async (_messages, _options, handlers) => {
    for (const ch of "The user wants a demo. Keep it short.\n\n") handlers.reasoning(ch)
    for (const ch of "Sure! Here is a quick demo.\n\n- **one** item\n- two items\n\n```ts\nconst x = 1\n```\n\nSee [docs](https://example.com) for `details`.\n") {
      handlers.content(ch)
      await wait(1)
    }
    handlers.done({ finishReason: "stop", predictedTokens: 42, predictedPerSecond: 90, promptTokens: 10, promptPerSecond: 500, elapsedMs: 500 })
  },
  vramUsedMiB: async () => 4989,
  appendSession: async () => {},
  readServerConfig: async () => ({ model: "models/unsloth/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q6_K.gguf", context: 65536, kv: "q8_0", parallel: 1, extra: [] }),
  writeServerConfig: async () => {},
  syncOpencodeWindow: async () => null,
  runningContext: async () => 65536,
}

const chat = createChat(live ? llama : fake)
const app = createTestApp({ columns: 110, rows: 32, view: chat.view, keys: chat.keys, theme, mouse: { motion: false }, colors: "truecolor" })
chat.attach({ redraw: () => { app.frame.redraw(); app.settle() }, exit: () => console.log("  (exit)") })
await chat.init({ poll: false })
app.settle()
const show = (label: string) => {
  console.log(`\n=== ${label} (focus: ${app.focused()}) ===`)
  console.log(app.screen().join("\n"))
}

show("1. empty chat")
app.type("What is a KV cache? Answer briefly.")
app.press("enter")
app.settle()
while (chat.state.busy === "streaming") await wait(10)
app.settle()
show("2. chat with a streamed answer")
app.press("tab")
app.settle()
show("3. tab -> sidebar focused")
app.press("down")
app.settle()
await wait(20)
app.settle()
show("4. arrow down -> Sessions view")
app.press("f2")
app.settle()
show("5. f2 -> Models")
app.press("f3")
app.settle()
show("6. f3 -> Server")
app.press("f4")
app.settle()
show("7. f4 -> Settings")
app.resize(80, 24)
app.press("f6")
app.settle()
show("8. back to chat at 80x24")
