import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runtimeStatus, startRuntime, stopRuntime } from "./control.mjs";

export async function main(args = process.argv.slice(2)) {
  const command = args[0];
  if (command === "start") {
    const status = await startRuntime();
    if (!status.installed) throw new Error("agent-runtime is not installed");
    console.log(status.running ? `agent-runtime running on 127.0.0.1:${status.port} (pid ${status.pid})` : "agent-runtime is stopped");
    return status.running ? 0 : 1;
  }
  if (command === "status") {
    const status = await runtimeStatus();
    console.log(!status.installed ? "agent-runtime is not installed" : status.running
      ? `agent-runtime running on 127.0.0.1:${status.port} (pid ${status.pid})`
      : "agent-runtime is stopped");
    return status.running ? 0 : 1;
  }
  if (command === "stop") {
    const result = await stopRuntime();
    console.log(result.stopped ? "agent-runtime stopped" : result.installed ? "agent-runtime is stopped" : "agent-runtime is not installed");
    return 0;
  }
  if (command === "trust") {
    const { trustTarget } = await import("../gpu-watch/core.mjs");
    console.log(trustTarget({ cwd: process.cwd(), target: args[1] }).text);
    return 0;
  }
  if (command === "serve") {
    const { serve } = await import("./server.mjs");
    await serve();
    return 0;
  }
  console.error("Usage: node agent-runtime/cli.mjs <serve|start|status|stop|trust [target]>");
  return 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; }).catch((err) => {
    console.error(`agent-runtime ${process.argv[2] || "command"} failed: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
