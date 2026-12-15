import { chmodSync, lstatSync, mkdirSync, openSync, readFileSync, closeSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { runtimeHome } from "./paths.mjs";

export function runtimePort() {
  const raw = process.env.AGENT_RUNTIME_PORT ?? "47831";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("AGENT_RUNTIME_PORT must be an integer from 1 to 65535");
  return port;
}

export function tokenFile() {
  return resolve(process.env.AGENT_RUNTIME_TOKEN_FILE || join(runtimeHome(), "token"));
}

export function ensureToken() {
  const file = tokenFile();
  const dir = runtimeHome();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let info;
  try { info = lstatSync(file); } catch (err) { if (err?.code !== "ENOENT") throw err; }
  if (info) {
    if (info.isSymbolicLink() || !info.isFile()) throw new Error("Runtime token path must be a regular file, not a link");
    chmodSync(file, 0o600);
    const token = readFileSync(file, "utf8").trim();
    if (token.length < 32) throw new Error("Runtime token file is invalid");
    return token;
  }
  const token = randomBytes(32).toString("base64url");
  let fd;
  try {
    fd = openSync(file, "wx", 0o600);
    writeFileSync(fd, `${token}\n`, "utf8");
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
    return readToken();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  chmodSync(file, 0o600);
  return token;
}

export function readToken() {
  const file = tokenFile();
  const info = lstatSync(file);
  if (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o777) !== 0o600) throw new Error("Runtime token file must be a regular 0600 file");
  const token = readFileSync(file, "utf8").trim();
  if (token.length < 32) throw new Error("Runtime token file is invalid");
  return token;
}
