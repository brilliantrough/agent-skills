import { realpathSync } from "node:fs";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { runtimeTools } from "./server.mjs";
import { ackRuntimeEvent, callRuntimeTool, claimRuntimeEvent, deliveryText } from "./client.mjs";
import { checkClaudeSession, claudeInbox } from "./claude.mjs";
import { DESCRIPTION, generate, TOOL } from "../image-gen/core.mjs";

const host = z.enum(["codex", "claude", "antigravity"]).parse(process.argv[2]);
const projectRoot = realpathSync(process.cwd());
process.env.AGENT_RUNTIME_NODE = process.execPath;
const agy = host === "antigravity";

function recipient(meta) {
  const id = {
    codex: meta?.threadId,
    antigravity: meta?.["antigravity.google/root_conversation_id"],
    claude: process.env.CLAUDE_CODE_SESSION_ID,
  }[host];
  if (!z.uuid().safeParse(id).success) throw new Error(`缺少 ${host} 当前会话 UUID，不能创建或读取任务`);
  return { host, sessionID: id, projectRoot };
}

// agy 将这一次 tools/call 的返回值当作后台任务结果。取消或断流时不确认，等租约到期重投。
class InboxTransport extends StdioServerTransport {
  pending = new Map();
  async send(message) {
    const receipt = this.pending.get(message.id);
    await super.send(message);
    if (!receipt) return;
    this.pending.delete(message.id);
    if (message.result?.content?.[0]?.text === receipt.text) {
      await ackRuntimeEvent(receipt.context, receipt.eventID).catch(error => console.error(error.message));
    }
  }
}

const transport = new InboxTransport();
const controller = new AbortController();
process.stdin.once("close", () => controller.abort());
process.stdin.once("end", () => controller.abort());
if (host === "claude" && process.env.CLAUDE_CODE_MESSAGING_SOCKET && process.env.CLAUDE_CODE_SESSION_ID) {
  const context = { host, sessionID: z.uuid().parse(process.env.CLAUDE_CODE_SESSION_ID), projectRoot };
  void claudeInbox(context, controller.signal);
}

serveStdio(() => {
  const hint = agy ? "登记提醒或启动监测后，立即调用一次 runtime_wait 后台收件，禁止轮询。" : "";
  const mcp = runtimeTools(async (tool, input, ctx) => {
    const context = recipient(ctx.mcpReq._meta);
    if (host === "claude") checkClaudeSession(context, !input.action || input.action === "schedule" || input.action === "start");
    const result = await callRuntimeTool(tool, input, context);
    if (agy && (result.details?.at || input.action === "start")) result.content += `\n${hint}`;
    return result;
  }, hint);
  mcp.registerTool(TOOL, {
    description: DESCRIPTION,
    inputSchema: z.object({
      prompt: z.string().min(1), reference: z.array(z.string()).optional(), size: z.string().optional(),
      quality: z.enum(["auto", "low", "medium", "high", "xhigh", "max"]).optional(),
      background: z.enum(["transparent", "opaque"]).optional(), model: z.string().optional(),
    }),
  }, async (input, ctx) => {
    const { base64, mimeType, note, path } = await generate(input, projectRoot, ctx.mcpReq.signal);
    return { content: [{ type: "text", text: `${path}\n${note}` }, { type: "image", data: base64, mimeType }] };
  });
  if (agy) mcp.registerTool("runtime_wait", {
    description: "后台等当前会话的下一条提醒或空卡通知。登记、恢复会话或收到消息后，仍有待办时只挂一次。不要轮询。",
    inputSchema: z.strictObject({}),
  }, async (_, { mcpReq }) => {
    const context = recipient(mcpReq._meta);
    if (mcpReq._meta["antigravity.google/conversation_id"] !== context.sessionID) {
      throw new Error("请在顶层会话调用 runtime_wait，子会话不得代收");
    }
    const signal = AbortSignal.any([mcpReq.signal, controller.signal]);
    for (;;) {
      const { event, idle } = await claimRuntimeEvent(context, { signal, waitMs: 25_000 });
      signal.throwIfAborted();
      if (idle) return { content: [{ type: "text", text: "当前会话没有待处理的任务，收件已结束。" }] };
      if (!event) continue;
      if (event.sessionID !== context.sessionID || event.projectRoot !== projectRoot) throw new Error("收件人或项目不匹配");
      const text = deliveryText(event, context);
      transport.pending.set(mcpReq.id, { context, eventID: event.id, text });
      return { content: [{ type: "text", text }] };
    }
  });
  return mcp;
}, { transport });
