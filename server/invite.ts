import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { readConfig } from "./config.js";
import { Store } from "./db.js";
const config = readConfig();
const store = new Store(config.database);
const code = store.invite();
mkdirSync(".local", { recursive: true, mode: 0o700 });
const path = `.local/invite-${Date.now()}.txt`;
writeFileSync(
  path,
  `${config.origin}\n邀请码：${code}\n请保管好邀请码，它是此项目的访问凭证。\n`,
  { mode: 0o600 },
);
chmodSync(path, 0o600);
console.log(`邀请码已保存至 ${path}`);
store.db.close();
