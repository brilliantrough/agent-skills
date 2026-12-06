import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const config = process.env.OPENCODE_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode");
const load = (path) => import(pathToFileURL(path).href);

export default {
  id: "agent-skills.legacy-tools",
  async setup(ctx) {
    const cm = await load(join(config, "vendor/context-mode/opencode/plugin.js"));
    return cm.setup(ctx); // context-mode v2 原生入口；工具、权限与 hooks 不再转发两遍。
  },
};
