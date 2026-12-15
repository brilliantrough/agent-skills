import { chmodSync, lstatSync, mkdirSync, openSync, readFileSync, closeSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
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

// chmod 在 Windows 只能切换只读标志。创建时就限定当前 SID，已有目录只核验，不接管权限。
function windowsState(create) {
  const dir = runtimeHome();
  const db = resolve(process.env.AGENT_RUNTIME_DB || join(dir, "runtime.sqlite3"));
  if (dirname(tokenFile()) !== dir || dirname(db) !== dir) throw new Error("Windows runtime 的令牌与数据库须放在同一私有状态目录");
  const shell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const command = `
    $ErrorActionPreference = 'Stop'
    $dir = $env:AGENT_RUNTIME_HOME
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($env:CREATE_RUNTIME_DIR -eq '1' -and ![IO.Directory]::Exists($dir)) {
      $acl = [Security.AccessControl.DirectorySecurity]::new()
      $acl.SetAccessRuleProtection($true, $false)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
      [void][IO.Directory]::CreateDirectory($dir, $acl)
    }
    $root = Get-Item -LiteralPath $dir -Force
    if (!$root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid runtime directory' }
    $rootAcl = $root.GetAccessControl()
    if (!$rootAcl.AreAccessRulesProtected -or !($rootAcl.Access | Where-Object {
        $_.AccessControlType -eq 'Allow' -and ($_.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit)
    })) { throw 'Expected a private inheritable Windows runtime ACL' }
    foreach ($item in @($root) + @(Get-ChildItem -LiteralPath $dir -Force)) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runtime state cannot be a link' }
      $acl = $item.GetAccessControl()
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or !$rules.Count -or
          ($rules | Where-Object { $_.IdentityReference -ne $sid })) { throw 'Expected private Windows runtime ACL' }
    }
  `;
  try {
    execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true, timeout: 8000, stdio: "pipe",
      env: { ...process.env, AGENT_RUNTIME_HOME: dir, CREATE_RUNTIME_DIR: create ? "1" : "0" },
    });
  } catch (error) {
    throw new Error(`Windows runtime 状态目录校验失败：${error.stderr?.toString().split(/\r?\n/)[0] || error.code}`, { cause: error });
  }
}

export function ensureToken() {
  const file = tokenFile();
  const dir = runtimeHome();
  if (process.platform === "win32") {
    mkdirSync(dirname(dir), { recursive: true });
    windowsState(true);
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  }
  let info;
  try { info = lstatSync(file); } catch (err) { if (err?.code !== "ENOENT") throw err; }
  if (info) {
    if (info.isSymbolicLink() || !info.isFile()) throw new Error("Runtime token path must be a regular file, not a link");
    if (process.platform !== "win32") chmodSync(file, 0o600);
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
  if (process.platform !== "win32") chmodSync(file, 0o600);
  return token;
}

let checkedFile;
export function readToken() {
  const file = tokenFile();
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Runtime token path must be a regular file, not a link");
  if (process.platform === "win32") {
    // 收件长轮询不能每次都启动 PowerShell。首次连接及令牌被替换时核验。
    const key = `${file}:${info.ino}:${info.ctimeMs}`;
    if (checkedFile !== key) windowsState(false);
    checkedFile = key;
  } else if ((info.mode & 0o777) !== 0o600) throw new Error("Runtime token file must be a regular 0600 file");
  const token = readFileSync(file, "utf8").trim();
  if (token.length < 32) throw new Error("Runtime token file is invalid");
  return token;
}
