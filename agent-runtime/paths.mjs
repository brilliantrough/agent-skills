import { homedir } from "node:os";
import { resolve } from "node:path";

export function runtimeHome() {
  return resolve(process.env.AGENT_RUNTIME_HOME || `${process.env.XDG_STATE_HOME || `${homedir()}/.local/state`}/agent-skills/agent-runtime`);
}
