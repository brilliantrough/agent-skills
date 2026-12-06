import { createEffect, createResource, onCleanup } from "solid-js";
import { createElement, spread } from "@opentui/solid";
import later from "./later-cli.js";

export default {
  id: later.id,
  setup(ctx) {
    return later.setup(ctx, (snapshot) => {
      const changes = new EventTarget();
      const dispose = ctx.ui.slot({
        append: "sidebar.content",
        render(input) {
          const [state, { refetch }] = createResource(() => input.sessionID, async (id) => {
            try { return { id, ...await snapshot(id) }; }
            catch { return { id, text: "Later · 状态未知" }; }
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
            // Native automation fires outside this plugin. Re-read at its deadline, not every second.
            const timer = setTimeout(() => void refetch(), Math.min(2_147_483_647, Math.max(5000, due - Date.now() + 250)));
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
    });
  },
};
