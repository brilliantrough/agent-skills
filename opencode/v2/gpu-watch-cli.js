import { gpuWatchStatusRpc, parseCommandArgs } from "./gpu-watch.js";

export default {
  id: "agent-skills.gpu-watch-cli",
  setup(ctx, mountSidebar) {
    const toast = (message, variant = "info") => ctx.ui.toast.show({ message, variant });
    const remote = ctx.client.rpc?.(gpuWatchStatusRpc);
    const locationOf = (id) => ({ location: ctx.data.session.get(id)?.location });

    const sidebar = mountSidebar?.(async (sessionID) => {
      if (!remote) return { text: "" };
      const res = await remote.status({ sessionID }, locationOf(sessionID));
      return { text: res?.sidebarText || "", nativeDue: res?.nativeDue };
    });
    const unsubscribe = remote?.events.on("changed", ({ data }) => sidebar?.changed(data.sessionID));

    function runAsync(fn, label) {
      void Promise.resolve().then(fn).catch((error) => toast(`gpu-watch ${label}失败：${error?.message ?? error}`, "error"));
    }

    function execute(rawArgs) {
      const route = ctx.ui.router.current();
      if (route.type !== "session") {
        toast("gpu-watch：请先进入一个会话", "warning");
        return true;
      }
      if (!remote) {
        toast("gpu-watch：未连接到服务端插件", "warning");
        return true;
      }
      const parsed = parseCommandArgs(rawArgs);
      const sessionID = route.sessionID;
      const loc = locationOf(sessionID);

      if (parsed.sub === "status") {
        runAsync(async () => {
          const res = await remote.status({ sessionID }, loc);
          sidebar?.changed(sessionID);
          toast(res?.text || "当前会话未开启 GPU 空卡监测。");
        }, "查询");
        return true;
      }
      if (parsed.sub === "stop") {
        runAsync(async () => {
          const res = await remote.stop({ sessionID, source: "手动" }, loc);
          sidebar?.changed(sessionID);
          toast(res?.text || "已关闭");
        }, "关闭");
        return true;
      }
      if (parsed.sub === "check") {
        runAsync(async () => {
          const res = await remote.check({ sessionID, target: parsed.target, probe: parsed.probe }, loc);
          toast(res?.text || "探测完成", res?.ok === false ? "warning" : "info");
        }, "探测");
        return true;
      }
      if (parsed.sub === "trust") {
        runAsync(async () => {
          const res = await remote.trust({ sessionID, target: parsed.target, probe: parsed.probe }, loc);
          toast(res?.text || "已信任", res?.ok === false ? "warning" : "info");
        }, "信任");
        return true;
      }
      if (parsed.sub === "start") {
        runAsync(async () => {
          const res = await remote.start({
            sessionID,
            target: parsed.target,
            probe: parsed.probe,
            interval: parsed.interval,
            source: "手动",
          }, loc);
          sidebar?.changed(sessionID);
          toast(res?.text || "已开启", String(res?.text || "").includes("首次采样失败") ? "warning" : "info");
        }, "开启");
        return true;
      }
      toast("用法：/gpu-watch on [主机或配置名] [间隔如10m] | /gpu-watch on probe <脚本> | /gpu-watch trust [目标或脚本] | /gpu-watch status | /gpu-watch now | /gpu-watch off", "warning");
      return true;
    }

    function consume(text) {
      const match = String(text ?? "").trim().match(/^\/?gpu-watch(?:\s+([\s\S]+))?$/i);
      if (!match) return false;
      return execute(match[1] ?? "");
    }

    ctx.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: [
        {
          id: "agent-skills.gpu-watch",
          title: "GPU/加速器空卡监测",
          group: "gpu-watch",
          palette: true,
          slash: { name: "gpu-watch", arguments: true },
          run: (text) => { execute(text ?? ""); },
        },
        {
          bind: "enter",
          run: () => {
            const input = ctx.renderer.currentFocusedRenderable;
            if (typeof input?.getClipboardText !== "function" || typeof input.plainText !== "string" || !consume(input.plainText)) return false;
            input.setText("");
          },
        },
      ],
    }));

    return () => {
      unsubscribe?.();
      sidebar?.dispose();
    };
  },
};
