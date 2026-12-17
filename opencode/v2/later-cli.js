import { cancelLater, dur, hhmm, laterSnapshot, laterStatusRpc, parseDelay, scheduleLater } from "./later.js";

export default {
  id: "agent-skills.later-cli",
  setup(ctx, mountSidebar) {
    const jobs = new Map();
    let nextId = 1;
    const toast = (message, variant = "info") => ctx.ui.toast.show({ message, variant });
    const auto = () => ctx.client.experimental?.automation;

    const last = new Map();
    const remote = ctx.client.rpc?.(laterStatusRpc);
    const locationOf = (id) => ({ location: ctx.data.session.get(id)?.location });
    // TUI 可能在另一台机器上，只有服务端能确认是否使用共享调度。
    function isShared(value) {
      if (typeof value !== "boolean") throw new Error("无法通过 RPC 确认排程后端，请检查服务端 later 插件");
      return value;
    }
    async function readQueue(sessionID) {
      const server = await remote?.status?.({ sessionID }, locationOf(sessionID));
      if (isShared(server?.shared)) return { rows: server.rows, recent: server.last, nativeDue: server.nativeDue };
      const local = await laterSnapshot({ auto: auto(), jobs, sessionID });
      const rows = [...local.rows, ...server.rows.map(row => ({ ...row, id: `Agent ${row.id}` }))].sort((a, b) => a.at - b.at);
      const recent = [last.get(sessionID), server.last, local.last].filter(Boolean).sort((a, b) => b.at - a.at)[0];
      return { rows, recent, nativeDue: local.rows.find((row) => !row.id.startsWith("#"))?.at };
    }
    const sidebar = mountSidebar?.(async (sessionID) => {
      const { rows, recent, nativeDue } = await readQueue(sessionID);
      const next = rows[0];
      const hasMemory = rows.some((row) => row.id.startsWith("#") || row.id.startsWith("Agent #"));
      const text = (next || recent) ? [
        `Later · ${rows.length} 条待发${hasMemory ? " · 内存态" : ""}`,
        ...(next ? [`${hhmm(next.at)} · ${next.preview}`] : []),
        ...(hasMemory ? ["重启不保留（未启用 automation）"] : []),
        ...(recent ? [`${hhmm(recent.at)} ${recent.action}`] : []),
      ].join("\n") : "";
      return { text, nativeDue };
    });
    const unsubscribe = remote?.events.on("changed", ({ data }) => sidebar?.changed(data.sessionID));
    function changed(sessionID, action) {
      last.set(sessionID, { at: Date.now(), action });
      sidebar?.changed(sessionID);
    }

    function scheduleMemory(sessionID, ms, text, delivered = text) {
      const id = nextId++;
      const at = Date.now() + ms;
      const timer = setTimeout(async () => {
        jobs.delete(id);
        try { await ctx.client.session.prompt({ sessionID, text: delivered, delivery: "steer" }); changed(sessionID, "已交给会话"); }
        catch (error) { changed(sessionID, "发送失败"); toast(`later #${id} 发送失败：${error?.message ?? error}`, "error"); }
      }, ms);
      jobs.set(id, { id, timer, at, sessionID, text });
      return { id, at };
    }

    function runAsync(fn, label) {
      void Promise.resolve().then(fn).catch((error) => toast(`later ${label}失败：${error?.message ?? error}`, "error"));
    }

    async function shared(sessionID, input) {
      const result = await remote?.runtime?.({ sessionID, input }, locationOf(sessionID));
      if (!isShared(result?.installed)) return false;
      toast(result.content);
      sidebar?.changed(sessionID);
      return true;
    }

    function consume(text) {
      const trimmed = text.trim();
      if (/^\/?later\s+list$/i.test(trimmed)) {
        const route = ctx.ui.router.current();
        if (route.type !== "session") { toast("later：请先进入一个会话", "warning"); return true; }
        runAsync(async () => {
          if (await shared(route.sessionID, { action: "list" })) return;
          const { rows } = await readQueue(route.sessionID);
          changed(route.sessionID, "手动查询");
          toast(rows.length ? rows.map((r) => `${r.id} ${new Date(r.at).toLocaleTimeString()}(${dur(r.at - Date.now())}后) ${r.preview}`).join("\n") : "later：没有待发送的排程");
        }, "查询");
        return true;
      }

      const cancelMatch = trimmed.match(/^\/?later\s+cancel\s+(\S+)$/i);
      if (cancelMatch) {
        const route = ctx.ui.router.current();
        if (route.type !== "session") { toast("later：请先进入一个会话", "warning"); return true; }
        const arg = cancelMatch[1];
        const all = arg.toLowerCase() === "all";
        runAsync(async () => {
          const sessionID = route.sessionID;
          if (await shared(sessionID, all ? { action: "cancel", all: true } : { action: "cancel", id: arg })) return;
          const serverIds = all ? await remote.cancelMemory({ sessionID }, locationOf(sessionID)) : [];
          const cancelled = await cancelLater({ auto: auto(), jobs, sessionID, id: arg, all });
          cancelled.push(...serverIds.map(id => `Agent ${id}`));
          changed(route.sessionID, cancelled.length ? "手动已取消" : "手动取消未匹配");
          toast(cancelled.length ? `later：已取消 ${cancelled.join(" ")}` : "later：没有匹配的排程", cancelled.length ? "info" : "warning");
        }, "取消");
        return true;
      }

      const match = trimmed.match(/^\/?later\s+(\S+)\s+([\s\S]+)$/i);
      const ms = match ? parseDelay(match[1]) : undefined;
      const prompt = match ? match[2].trim() : "";
      if (!ms || !prompt) return false;

      const route = ctx.ui.router.current();
      if (route.type !== "session") { toast("later：请先进入一个会话", "warning"); return true; }
      runAsync(async () => {
        if (await shared(route.sessionID, { action: "schedule", delay: match[1], prompt })) return;
        const res = await scheduleLater({ auto: auto(), sessionID: route.sessionID, ms, text: prompt, scheduledBy: "user", scheduleMemory });
        changed(route.sessionID, res.backend === "memory" ? "手动已排程(内存)" : "手动已排程");
        const suffix = res.backend === "memory" ? "（内存态·重启不保留）" : "";
        toast(`later ${res.id} → ${new Date(res.at).toLocaleTimeString()}${suffix}：${prompt}`);
      }, "排程");
      return true;
    }

    ctx.keymap.layer(() => ({ mode: "global", priority: 100, commands: [
      { id: "agent-skills.later", title: "延迟发送 prompt", group: "later", palette: true, slash: { name: "later", arguments: true },
        run: (text) => { if (!consume(`later ${text ?? ""}`)) toast("later 5h 检查结果 / later list / later cancel all"); } },
      { bind: "enter", run: () => {
        const input = ctx.renderer.currentFocusedRenderable;
        if (typeof input?.getClipboardText !== "function" || typeof input.plainText !== "string" || !consume(input.plainText)) return false;
        input.setText("");
      } },
    ] }));
    return () => {
      unsubscribe?.(); sidebar?.dispose();
      for (const job of jobs.values()) clearTimeout(job.timer);
      jobs.clear();
    };
  },
};
