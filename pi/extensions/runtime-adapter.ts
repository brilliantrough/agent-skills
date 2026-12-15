import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { callRuntimeTool, isRuntimeInstalled, pollInbox } from "../../agent-runtime/client.mjs";
import registerLater from "./later.ts";

function piRuntimeContext(ctx: ExtensionContext) {
  return { host: "pi", sessionID: ctx.sessionManager.getSessionId(), projectRoot: realpathSync(ctx.cwd) };
}

export function callPiRuntimeTool(tool: string, input: unknown, ctx: ExtensionContext) {
  return callRuntimeTool(tool, input, piRuntimeContext(ctx));
}

export default function runtimeAdapter(pi: ExtensionAPI) {
  const installed = isRuntimeInstalled();
  registerLater(pi, installed ? (input, ctx) => callPiRuntimeTool("later", input, ctx) : undefined);
  if (!installed) return;
  // Pi 的扩展 API 返回 void；只有本条用户消息的 message_start 能确认已进入会话。
  let pending: { marker: string; confirm: () => void } | undefined;
  pi.on("message_start", ({ message }) => {
    if (!pending || message.role !== "user") return;
    const text = typeof message.content === "string" ? message.content
      : message.content.map(part => part.type === "text" ? part.text : "").join("\n");
    if (text.includes(pending.marker)) pending.confirm();
  });
  let controller: AbortController | undefined;
  let polling: Promise<void> | undefined;
  async function stopInbox() {
    controller?.abort();
    await polling;
  }
  pi.on("session_start", async (_event, ctx) => {
    await stopInbox();
    const context = piRuntimeContext(ctx);
    controller = new AbortController();
    const { signal } = controller;
    polling = pollInbox(context, signal, async (event: { text: string; category: string }, renew: () => Promise<unknown>) => {
      const marker = `Runtime-Message-ID: ${randomUUID()}`;
      const { promise, resolve: confirm, reject } = Promise.withResolvers<void>();
      const cancel = () => reject(new Error("Pi 会话已关闭"));
      const check = async () => {
        try {
          if (ctx.isIdle()) throw new Error("Pi 未确认收到消息");
          await renew();
          if (pending?.marker === marker) timer = setTimeout(check, 20_000);
        } catch (error) { reject(error); }
      };
      let timer = setTimeout(check, 20_000);
      pending = { marker, confirm };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        pi.sendUserMessage(`${event.text}\n${marker}`, { deliverAs: "followUp" });
        await promise;
      } finally {
        pending = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
      }
      pi.events.emit(`agent-skills:${event.category}-delivered`, {});
    });
  });
  pi.on("session_shutdown", stopInbox);
}
