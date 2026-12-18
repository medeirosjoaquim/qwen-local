// main.ts - entry point: runs the chat UI in the terminal (node main.ts, or the native build from `npm run build`).
import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { runApp } from "tui"
import { createChat, theme } from "./app.ts"
import { DOJO, health, appendSession, listModels, listSessions, readServerConfig, readSession, runScript, runningContext, streamChat, syncOpencodeWindow, vramUsedMiB, writeServerConfig } from "./llama.ts"

// Errors also go to logs/tui.log: a compiled app has no console to print an uncaught exception to.
const logPath = join(DOJO, "logs", "tui.log")
async function logError(where: string, error: unknown) {
  await mkdir(join(DOJO, "logs"), { recursive: true }).catch(() => {})
  await appendFile(logPath, `${new Date().toISOString()} ${where}: ${error instanceof Error ? error.stack ?? error.message : error}\n`).catch(() => {})
}
process.on("uncaughtException", (error) => void logError("uncaught", error))
process.on("unhandledRejection", (error) => void logError("rejection", error))

const chat = createChat({
  health,
  listModels,
  runScript,
  streamChat,
  vramUsedMiB: vramUsedMiB,
  appendSession,
  readServerConfig,
  writeServerConfig,
  syncOpencodeWindow,
  runningContext,
  listSessions,
  readSession,
  reportError: (where, error) => void logError(where, error),
})
const app = runApp({ view: chat.view, keys: chat.keys, theme, mouse: { motion: false } })
chat.attach(app)
chat.init().catch((error) => {
  void logError("init", error)
  app.exit(1)
})
