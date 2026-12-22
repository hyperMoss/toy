// Deterministic test infrastructure only. Production never imports or enables this provider.
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { Store } from "../server/db.js";
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const context = JSON.parse(request.messages[1].content);
  const requestText = context.request as string;
  const color = /绿色/.test(requestText) ? "#dcebdd" : "#f7f1e5";
  const title = /山间/.test(requestText) ? "山间咖啡" : "慢时光咖啡";
  const html = `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>*{box-sizing:border-box}body{margin:0;color:#3c4436;background:${color};font-family:system-ui}nav{display:flex;justify-content:space-between;padding:24px 6%;font-size:14px;border-bottom:1px solid #ddd}main{padding:70px 7%;max-width:1100px;margin:auto}small{letter-spacing:4px;color:#9c926f}h1{font-family:Georgia,serif;font-size:clamp(40px,7vw,76px);font-weight:500;line-height:1.2;margin:24px 0}p{line-height:2;color:#82856f;max-width:480px}button{border:0;border-radius:6px;padding:14px 25px;background:#657455;color:white;cursor:pointer}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:15px;margin-top:50px}.card{padding:25px 17px;border:1px solid #d8ddc8;border-radius:10px}footer{padding:25px 7%;font-size:12px;color:#989b86}@media(max-width:500px){main{padding:45px 7%}.cards{grid-template-columns:1fr}nav{font-size:11px}}</style></head><body><nav><b>${title}</b><a href="#story">我们的故事 ↗</a></nav><main><small>A MOMENT, JUST FOR YOU</small><h1>${title}<br>把日子，慢慢喝。</h1><p>一杯咖啡，一点留白。为忙碌的生活留出片刻，感受认真制作的每一份温暖。</p><button id="more">了解我们的故事</button><p id="story" hidden>让咖啡成为人与人之间温暖的连接。</p><div class="cards"><div class="card">01 / 认真烘焙</div><div class="card">02 / 温暖空间</div><div class="card">03 / 日常灵感</div></div></main><footer>地址与营业时间：待补充 · 此页面由独立自动化测试接口生成</footer><script>document.getElementById('more').addEventListener('click',()=>document.getElementById('story').hidden=false)</script></body></html>`;
  await new Promise((r) => setTimeout(r, 450));
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify(
              requestText.endsWith("生成方式：方阵引擎")
                ? { name: "青岚", spawn: 3, bonus: "multi", hue: 150 }
                : context.workflowMode === "app_codegen"
                  ? {
                      kind: "deliver_app",
                      title: context.draftDefinition.name,
                      appDefinition: {
                        ...context.draftDefinition,
                        theme: {
                          accent: "#346655",
                          surface: "#eef5ef",
                          cardBg: "#fff",
                        },
                      },
                      summary: "生成求职应用",
                      requirements: requestText,
                      assumptions: [],
                      codeNotes: "保留规则和视图",
                    }
                  : {
                      kind: "deliver",
                      title,
                      html,
                      summary: "已更新咖啡店展示页。",
                      requirements: "独立咖啡店展示页，地址待补充",
                      assumptions: ["地址与营业时间待补充"],
                    },
            ),
          },
          finish_reason: "stop",
        },
      ],
      usage: { total_tokens: 500 },
    }),
  );
});
provider.listen(3102, "127.0.0.1");
const store = new Store(":memory:");
const code = store.invite();
mkdirSync(".local", { recursive: true });
writeFileSync(".local/e2e-invite.json", JSON.stringify({ code }), {
  mode: 0o600,
});
const { app } = createApp(
  {
    ...readConfig(),
    jevBaseUrl: "",
    asrApiKey: "",
    origin: "http://127.0.0.1:3101",
    baseUrl: "http://127.0.0.1:3102",
    apiKey: "test-fixture-only",
    model: "test-fixture-model",
    monthlyBudget: 2000000,
  },
  undefined,
  store,
);
app.listen(3101, "127.0.0.1", () =>
  console.log("Isolated E2E fixture ready on 3101."),
);
