import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { formatLaterMessage } from "./messages.mjs";

export class RuntimeStore {
  onEnqueue;
  constructor(filename) {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    if (process.platform !== "win32") chmodSync(filename, 0o600);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS later_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        host TEXT NOT NULL, sessionID TEXT NOT NULL, projectRoot TEXT NOT NULL,
        prompt TEXT NOT NULL, scheduledBy TEXT NOT NULL,
        scheduledAt INTEGER NOT NULL, dueAt INTEGER NOT NULL, delayMs INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS later_due ON later_jobs(dueAt);
      CREATE TABLE IF NOT EXISTS watches (
        host TEXT NOT NULL, sessionID TEXT NOT NULL, projectRoot TEXT NOT NULL,
        dueAt INTEGER, record TEXT NOT NULL,
        PRIMARY KEY(host, sessionID, projectRoot)
      );
      CREATE TABLE IF NOT EXISTS inbox (
        id INTEGER PRIMARY KEY, category TEXT NOT NULL,
        host TEXT NOT NULL, sessionID TEXT NOT NULL, projectRoot TEXT NOT NULL,
        text TEXT NOT NULL, lease TEXT, availableAt INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS inbox_claim ON inbox(host, projectRoot, availableAt);
    `);
  }

  close() { this.db.close(); }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  schedule({ host, sessionID, projectRoot, prompt, scheduledBy, scheduledAt, dueAt, delayMs }) {
    const result = this.db.prepare(`INSERT INTO later_jobs
      (host,sessionID,projectRoot,prompt,scheduledBy,scheduledAt,dueAt,delayMs)
      VALUES (?,?,?,?,?,?,?,?)`).run(host, sessionID, projectRoot, prompt, scheduledBy, scheduledAt, dueAt, delayMs);
    return Number(result.lastInsertRowid);
  }

  listJobs({ host, sessionID, projectRoot }) {
    return this.db.prepare(`SELECT id, prompt, dueAt AS at, delayMs, scheduledAt FROM later_jobs
      WHERE host=? AND sessionID=? AND projectRoot=? ORDER BY dueAt,id`).all(host, sessionID, projectRoot);
  }

  cancelJobs({ host, sessionID, projectRoot, id, all }) {
    return this.db.prepare(`DELETE FROM later_jobs WHERE host=? AND sessionID=? AND projectRoot=? AND (? OR id=?)`)
      .run(host, sessionID, projectRoot, Number(all), id ?? null).changes;
  }

  enqueue({ host, sessionID, projectRoot }, category, text) {
    this.db.prepare(`INSERT INTO inbox (host,sessionID,projectRoot,category,text) VALUES (?,?,?,?,?)`)
      .run(host, sessionID, projectRoot, category, text);
    this.onEnqueue?.();
  }

  enqueueDue(now) {
    if (!this.db.prepare("SELECT 1 FROM later_jobs WHERE dueAt<=? LIMIT 1").get(now)) return;
    this.transaction(() => {
      const due = this.db.prepare("SELECT * FROM later_jobs WHERE dueAt<=? ORDER BY dueAt,id").all(now);
      for (const job of due) this.enqueue(job, "later", formatLaterMessage({ ...job, text: job.prompt }));
      this.db.prepare("DELETE FROM later_jobs WHERE dueAt<=?").run(now);
    });
  }

  watch({ host, sessionID, projectRoot }) {
    const row = this.db.prepare("SELECT record FROM watches WHERE host=? AND sessionID=? AND projectRoot=?")
      .get(host, sessionID, projectRoot);
    return row ? JSON.parse(row.record) : null;
  }

  dueWatches(now) {
    return this.db.prepare("SELECT record FROM watches WHERE dueAt<=?").all(now).map(row => JSON.parse(row.record));
  }

  saveWatch(record, message) {
    const { host, sessionID, projectRoot, nextDueAt } = record;
    this.transaction(() => {
      this.db.prepare(`INSERT OR REPLACE INTO watches VALUES (?,?,?,?,?)`)
        .run(host, sessionID, projectRoot, nextDueAt, JSON.stringify(record));
      if (message) this.enqueue(record, "gpu-watch", message);
      if (!record.active) this.db.prepare(`DELETE FROM inbox WHERE category='gpu-watch' AND host=? AND sessionID=? AND projectRoot=?`)
        .run(host, sessionID, projectRoot);
    });
  }

  hasInbox({ host, sessionID, projectRoot }) {
    return this.db.prepare("SELECT 1 FROM inbox WHERE host=? AND sessionID=? AND projectRoot=? LIMIT 1")
      .get(host, sessionID, projectRoot);
  }

  nextCodexRecipient() {
    return this.db.prepare(`SELECT host,sessionID,projectRoot FROM inbox
      WHERE host='codex' AND availableAt<=? ORDER BY id LIMIT 1`).get(Date.now());
  }

  claim({ host, sessionID, projectRoot }) {
    const now = Date.now();
    // 每次领取返回新的租约 ID，过期的消费者不能确认下一次领取。
    return this.db.prepare(`UPDATE inbox SET lease=?,availableAt=? WHERE id=(
      SELECT id FROM inbox WHERE host=? AND projectRoot=? AND (? IS NULL OR sessionID=?) AND availableAt<=?
      ORDER BY id LIMIT 1) RETURNING lease AS id,category,text,sessionID,projectRoot`)
      .get(randomUUID(), now + 60_000, host, projectRoot, sessionID ?? null, sessionID ?? null, now) ?? null;
  }

  settle({ host, sessionID, projectRoot, eventID }, operation) {
    const now = Date.now();
    const [action, ...args] = {
      ack: ["DELETE FROM inbox"],
      release: ["UPDATE inbox SET lease=NULL,availableAt=?", now + 1000],
      renew: ["UPDATE inbox SET availableAt=?", now + 60_000],
    }[operation];
    return this.db.prepare(`${action} WHERE host=? AND sessionID=? AND projectRoot=? AND lease=? AND availableAt>?`)
      .run(...args, host, sessionID, projectRoot, eventID, now).changes > 0;
  }
}
