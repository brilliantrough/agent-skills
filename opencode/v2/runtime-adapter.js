import { realpathSync } from "node:fs";
import { callRuntimeTool, isRuntimeInstalled, pollInbox } from "../../agent-runtime/client.mjs";

export async function sessionDirectory(ctx, sessionID) {
  const session = await ctx.session.get({ sessionID });
  if (session.time?.archived != null) throw new Error("OpenCode 会话已归档");
  return realpathSync(session.location.directory);
}

export async function callOpenCodeRuntimeTool(ctx, tool, input, sessionID) {
  const projectRoot = await sessionDirectory(ctx, sessionID);
  return callRuntimeTool(tool, input, { host: "opencode", sessionID, projectRoot });
}

export default {
  id: "agent-skills.runtime-adapter",
  setup(ctx) {
    if (!isRuntimeInstalled()) return;
    const controller = new AbortController();
    const filter = { host: "opencode", projectRoot: realpathSync(ctx.location.directory) };
    const polling = pollInbox(filter, controller.signal, async ({ sessionID, text, projectRoot }) => {
      if (await sessionDirectory(ctx, sessionID) !== projectRoot || controller.signal.aborted) {
        throw new Error("OpenCode 会话不在原项目或已关闭");
      }
      await ctx.session.prompt({ sessionID, text, delivery: "steer" });
    });
    return async () => {
      controller.abort();
      await polling;
    };
  },
};
