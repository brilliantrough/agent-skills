import { createEffect, createResource, onCleanup } from "solid-js";
import { createElement, spread } from "@opentui/solid";
import later from "./later-cli.js";
import gpuWatch from "./gpu-watch-cli.js";

function mountSidebarSlot(ctx, fallbackLabel, snapshot, dueDelayMs = 250) {
  const changes = new EventTarget();
  const dispose = ctx.ui.slot({
    append: "sidebar.content",
    render(input) {
      const [state, { refetch }] = createResource(() => input.sessionID, async (id) => {
        try { return { id, ...await snapshot(id) }; }
        catch { return { id, text: `${fallbackLabel} · 状态未知` }; }
      });
      createEffect(() => {
        const id = input.sessionID;
        const refresh = () => { void refetch(); };
        changes.addEventListener(id, refresh);
        onCleanup(() => changes.removeEventListener(id, refresh));
      });
      createEffect(() => {
        const due = state()?.nativeDue;
        if (due == null) return;
        // Native automation fires outside this plugin. Re-read after its deadline, not every second.
        const timer = setTimeout(() => void refetch(), Math.min(2_147_483_647, Math.max(5000, due - Date.now() + dueDelayMs)));
        onCleanup(() => clearTimeout(timer));
      });
      return () => {
        const view = state();
        if (view?.id !== input.sessionID || !view?.text) return null;
        const element = createElement("text");
        spread(element, { children: view.text });
        return element;
      };
    },
  });
  return { changed: (id) => changes.dispatchEvent(new Event(id)), dispose };
}

export default {
  id: "agent-skills.tui",
  setup(ctx) {
    const stopLater = later.setup(ctx, (snapshot) => mountSidebarSlot(ctx, "Later", snapshot, 250));
    const stopGpuWatch = gpuWatch.setup(ctx, (snapshot) => mountSidebarSlot(ctx, "GPU Watch", snapshot, 2500));
    return () => {
      stopGpuWatch?.();
      stopLater?.();
    };
  },
};
