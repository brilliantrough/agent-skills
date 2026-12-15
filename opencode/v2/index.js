import runtimeAdapter from "./runtime-adapter.js";
import later from "./later.js";
import gpuWatch from "./gpu-watch.js";
import affinity from "./request-affinity.js";
import context from "./context-rewrite.js";
import image from "./image-gen.js";
import agentBus from "./agent-bus.js";

export default {
  id: "agent-skills",
  async setup(ctx) {
    const cleanups = [];
    const cleanup = async () => { for (const stop of cleanups.reverse()) await stop?.(); };
    try {
      for (const plugin of [runtimeAdapter, later, gpuWatch, affinity, context, image, agentBus]) cleanups.push(await plugin.setup(ctx));
      return cleanup;
    } catch (error) { await cleanup(); throw error; }
  },
};
