import { isGameRequest } from "./gameIntent.js";

export function newBrief(text: string) {
  if (
    /^(?:请|帮我)?(?:取消|不要做|不做|撤销|以后|每次|刚才|继续|再加|加一个|沿用|保留|基于|原来的|在这个|在现有|给这个|给这个页面|修改|调整|优化|把|给现有|在原|不想做)|游戏公司|游戏职位|游戏岗位|投简历|求职进度|职位列表|切换到/.test(
      text,
    )
  )
    return false;
  return (
    isGameRequest(text) ||
    /(?:做|建|写|开发|打造|设计|生成|制作|搭建|想要|来个|create|build|make).{0,70}(?:2048|网站|网页|页面|官网|主页|个人网站|展示页|介绍页|落地页|作品集|应用|小程序|工具|系统|计算器|计时器|记账本?|日历|待办|app|game|website|portfolio|dashboard)|^(?:2048|数字合并|作品集|展示页|小游戏|咖啡店官网)$/i.test(
      text,
    )
  );
}
export const topics = {
  merge: ["数字合并", "Tile-matching video game", "滑块类游戏"],
  game: ["互动游戏", "Puzzle video game", "益智游戏"],
  coffee: ["咖啡店", "Coffeehouse", "咖啡館"],
  portfolio: ["作品集", "Electronic portfolio", "作品集"],
  site: ["展示网页", "Web design", "网页设计"],
  timer: ["计时器", "Pomodoro Technique", "番茄工作法"],
  finance: ["记账", "Personal finance", "个人理财"],
  task: ["任务管理", "Task management", "任务管理"],
  app: ["互动应用", "Application software", "应用软件"],
} as const;
export type Topic = keyof typeof topics;
export function topicFor(t: string): Topic {
  if (/2048|数字合[并成]|合[并成]数字|merge game/i.test(t)) return "merge";
  if (isGameRequest(t) || /\bgame\b/i.test(t)) return "game";
  if (/咖啡|coffee/i.test(t)) return "coffee";
  if (/作品集|portfolio/i.test(t)) return "portfolio";
  if (/计时|番茄|timer/i.test(t)) return "timer";
  if (/记账|预算|收支/i.test(t)) return "finance";
  if (/待办|任务|todo/i.test(t)) return "task";
  return /网页|官网|网站|主页|展示|介绍页|落地|website/i.test(t)
    ? "site"
    : "app";
}
export type Source = { title: string; url: string; features?: string[] };
export type Plan = {
  id: string;
  title: string;
  why: string;
  actions: string[];
  features: string[];
};
export type Research = { sources: Source[]; plans: Plan[]; remote: boolean };
export function plansFor(topic: Topic): Plan[] {
  const game = topic === "game",
    merge = topic === "merge";
  const site = ["coffee", "portfolio", "site"].includes(topic);
  const subject = topics[topic][0];
  const rows =
    topic === "timer"
      ? [
          [
            "专注循环",
            "交替安排工作与休息，适合连续任务",
            "一键开始专注",
            "先选时长再启动",
            "休息提醒",
            "累计专注轮次",
          ],
          [
            "倒计时面板",
            "适合快速开始单次限时活动",
            "选择预设时长",
            "加减分钟后开始",
            "暂停与继续",
            "结束闪烁提醒",
          ],
          [
            "分段计时",
            "按阶段复盘时间分配",
            "点击记录分段",
            "空格键记录分段",
            "分段历史",
            "最快分段高亮",
          ],
        ]
      : topic === "finance"
        ? [
            [
              "流水速记",
              "优先减少记录每笔收支的操作",
              "分类后点数字键盘",
              "先选金额再归类",
              "本次收支合计",
              "撤销最近一笔",
            ],
            [
              "预算进度",
              "从剩余额度查看支出空间",
              "预算档位切换",
              "逐类分配额度",
              "超额高亮",
              "分类进度条",
            ],
            [
              "分类洞察",
              "快速对比不同用途的花费",
              "点图查看类别",
              "标签筛选",
              "类别占比",
              "按金额排序",
            ],
          ]
        : merge
          ? [
              [
                "滑动方阵",
                "四向滑动让整盘移动，相同数字合并，适合规划多步连锁",
                "滑动与方向键，5×5 棋盘",
                "滑动与方向键，4×5 棋盘",
                "收集三枚 64 获胜",
                "30 步挑战最高分",
              ],
              [
                "相邻连线",
                "自己圈选相邻同值数字，适合精确控制合并位置",
                "拖动连线，松手合并",
                "依次点击，双击结算",
                "合成六组长链获胜",
                "限时 90 秒冲分",
              ],
              [
                "落点连锁",
                "选择列投放数字，纵向堆叠，适合单手操作",
                "点击选列投放",
                "左右键瞄准，空格投放",
                "连续触发三次连锁获胜",
                "填满前挑战最高分",
              ],
            ]
          : game
            ? [
                [
                  "关卡探索",
                  "分关掌握规则，适合循序渐进",
                  "点击目标",
                  "方向键与触控移动",
                  "三关递进",
                  "收集徽章",
                ],
                [
                  "限时挑战",
                  "短局反馈快，适合反复挑战",
                  "点击判定",
                  "滑动判定",
                  "60 秒倒计时",
                  "连击延时",
                ],
                [
                  "回合策略",
                  "每步可思考，适合规划路线",
                  "点选后确认",
                  "拖放操作",
                  "有限步数",
                  "单步撤回",
                ],
              ]
            : site
              ? [
                  [
                    "故事长页",
                    "按顺序介绍" + subject + "，适合首次了解",
                    "滚动分章",
                    "目录跳转",
                    "故事时间线",
                    "常见问题折叠",
                  ],
                  [
                    "分类画廊",
                    "快速比较多项内容，适合浏览" + subject,
                    "标签筛选",
                    "左右轮播",
                    "详情弹层",
                    "双栏比较",
                  ],
                  [
                    "行动导览",
                    "先回答访客最关心的问题，缩短查找路径",
                    "锚点导航",
                    "分组展开",
                    "重点信息卡",
                    "访问指南",
                  ],
                ]
              : [
                  [
                    "快捷面板",
                    "把" + subject + "的常用操作放在首屏",
                    "一键执行",
                    "选择参数后执行",
                    "本次操作摘要",
                    "撤销上一步",
                  ],
                  [
                    "分步向导",
                    "拆解" + subject + "流程，降低首次使用难度",
                    "逐步确认",
                    "可跳步导航",
                    "进度提示",
                    "完成前复核",
                  ],
                  [
                    "数据概览",
                    "从汇总下钻到细节，方便对比变化",
                    "标签筛选",
                    "点图查看详情",
                    "分类汇总",
                    "时间轴",
                  ],
                ];
  return rows.map(([title, why, a, b, c, d], i) => ({
    id: ["first", "second", "third"][i],
    title,
    why,
    actions: [a, b],
    features: [c, d],
  }));
}
export function brief(
  text: string,
  plan: Plan,
  action: string,
  feature: string,
  style: string,
  notes: string,
) {
  return [
    "【新建已确认】",
    text,
    "方案：" + plan.title + " · " + plan.why,
    "核心交互：" + action,
    "功能目标：" + feature,
    "风格：" + style,
    notes && "补充：" + notes,
  ]
    .filter(Boolean)
    .join("\n");
}
export const signals = [
  "2048",
  "滑动",
  "键盘",
  "连线",
  "点击",
  "限时",
  "单手",
  "分类",
  "画廊",
  "故事",
  "导航",
  "分步",
  "快捷",
  "统计",
  "简约",
  "暗色",
  "手机",
  "桌面",
] as const;

export const gridMarker = "生成方式：方阵引擎";
