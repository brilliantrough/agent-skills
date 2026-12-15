import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

// 不经过 cmd.exe：排程正文和安装路径必须始终是独立参数。
export function hostCommand(name, args) {
  if (process.platform !== "win32") return [name, args];
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const exe = join(dir, name + ".exe");
    if (existsSync(exe)) return [exe, args];
    if (name === "codex" && existsSync(join(dir, "codex.cmd"))) {
      const js = join(dir, "node_modules/@openai/codex/bin/codex.js");
      if (existsSync(js)) return [process.execPath, [js, ...args]];
    }
  }
  throw new Error(`PATH 中找不到可直接执行的 ${name} 客户端`);
}

export function runtimeHome() {
  return resolve(process.env.AGENT_RUNTIME_HOME || `${process.env.XDG_STATE_HOME || `${homedir()}/.local/state`}/agent-skills/agent-runtime`);
}
