import { createConnection } from "node:net";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { pollInbox } from "./client.mjs";

const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const socket = process.env.CLAUDE_CODE_MESSAGING_SOCKET;

function transcriptPath(context) {
  const project = context.projectRoot.replace(/[^a-zA-Z0-9]/g, "-");
  return join(config, "projects", project, `${context.sessionID}.jsonl`);
}

// /clear 不会刷新已启动的 MCP 子进程环境，按父进程的当前登记复核收件人。
export function checkClaudeSession(context, scheduling = false) {
  const record = JSON.parse(readFileSync(join(config, "sessions", `${process.ppid}.json`), "utf8"));
  if (!socket || record.pid !== process.ppid || record.sessionId !== context.sessionID ||
      realpathSync(record.cwd) !== context.projectRoot || record.messagingSocketPath !== socket) {
    throw new Error("Claude Code 会话或收件地址已变化，请启用本机会话消息并重新连接 MCP");
  }
  if (scheduling && !existsSync(transcriptPath(context))) {
    throw new Error("找不到 Claude Code 会话日志，无法确认收件。请启用会话保存后再排程。");
  }
}

function send(text, signal) {
  return new Promise((resolve, reject) => {
    const client = createConnection({ path: socket, signal }, () => {
      const token = process.env.CLAUDE_CODE_MESSAGING_TOKEN;
      if (token) client.write(`${JSON.stringify({ type: "auth", token })}\n`);
      client.end(`${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`);
    });
    client.on("error", reject);
    client.setTimeout(5000, () => client.destroy(new Error("Claude Code 收件连接超时")));
    client.on("close", () => resolve());
  });
}

export async function claudeInbox(context, signal) {
  const transcript = transcriptPath(context);
  await pollInbox(context, signal, async (event, renew) => {
    checkClaudeSession(context);
    const start = statSync(transcript).size;
    const marker = `Runtime-Message-ID: ${randomUUID()}`;
    await send(`${event.text}\n${marker}`, signal);
    // socket 没有回执；只有同一会话新写入的 peer 用户消息才算送达。
    const file = await open(transcript, "r");
    try {
      let nextRenew = Date.now() + 20_000;
      let partial = "", offset = start;
      const buffer = Buffer.alloc(65536);
      const decoder = new TextDecoder();
      for (;;) {
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        offset += bytesRead;
        const lines = (partial + decoder.decode(buffer.subarray(0, bytesRead), { stream: true })).split("\n");
        partial = lines.pop();
        for (const line of lines) {
          if (!line.includes(marker)) continue;
          const item = JSON.parse(line);
          if (item.sessionId === context.sessionID && item.type === "user" && item.origin?.kind === "peer" && item.message?.content?.includes(marker)) return;
        }
        checkClaudeSession(context);
        if (Date.now() >= nextRenew) {
          await renew();
          nextRenew = Date.now() + 20_000;
        }
        if (!bytesRead) await delay(750, undefined, { signal });
      }
    } finally { await file.close(); }
  });
}
