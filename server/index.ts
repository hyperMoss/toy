import { readConfig } from "./config.js";
import { createApp } from "./app.js";
const config = readConfig();
const { app, runner } = createApp(config);
app.listen(config.port, config.host, () => {
  console.log(`toy is running at ${config.origin}`);
  if (runner.readiness()) console.log(runner.readiness());
});
