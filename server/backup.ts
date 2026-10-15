import { backup } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { readConfig } from "./config.js";
import { Store } from "./db.js";
const store = new Store(readConfig().database);
mkdirSync(".local/backups", { recursive: true, mode: 0o700 });
const destination = `.local/backups/toy-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`;
try {
  await backup(store.db, destination);
  chmodSync(destination, 0o600);
  console.log(`数据库一致性备份已保存：${destination}`);
} finally {
  store.db.close();
}
