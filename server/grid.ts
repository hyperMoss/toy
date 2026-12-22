import { z } from "zod";
import { plansFor, gridMarker } from "../shared/discovery.js";
export const gridPrompt =
  "为用户已选定的原创滑动方阵设计规则。只输出一个 JSON 对象，仅含四个键 name、spawn、bonus、hue。name 为原创中文名2到8字，禁止沿用现成作品名称。spawn 为每隔几步出现一个4（2到6的整数），其他步出现2。bonus 按玩法从 chain（连续合并加倍）或 multi（单步多组合并加倍）选一个。hue 为0到359整数，遵守用户风格。";
const spec = z
  .object({
    name: z.string().regex(/^[\p{Script=Han}]{2,8}$/u),
    spawn: z.number().int().min(2).max(6),
    bonus: z.enum(["chain", "multi"]),
    hue: z.number().int().min(0).max(359),
  })
  .strict();

export function gridOptions(prompt: string) {
  const plan = plansFor("merge")[0];
  const [style, marker] = prompt.split("\n").slice(-2);
  const [title, action, feature] = prompt.split("\n").slice(-5, -2);
  if (
    marker !== gridMarker ||
    !title?.startsWith("方案：滑动方阵") ||
    !plan.actions.some((a) => action === "核心交互：" + a) ||
    !plan.features.some((f) => feature === "功能目标：" + f)
  )
    return;
  return {
    width: action.includes("4×") ? 4 : 5,
    challenge: feature.includes("30 步"),
    dark: style.includes("深色"),
    warm: style.includes("暖色"),
  };
}
export function grid(
  raw: string,
  request: string,
  options: NonNullable<ReturnType<typeof gridOptions>>,
) {
  const { name, spawn, bonus, hue } = spec.parse(JSON.parse(raw));
  const { width, challenge, dark, warm } = options;
  const source = "模型设计名称、出块节奏、奖励与色相 · 本地棋盘引擎";
  const rule =
    (challenge ? "30 步内挑战最高分" : "合成三枚 64 获胜") +
    "。每 " +
    spawn +
    " 步出现 4，" +
    (bonus === "chain" ? "连续两步合并" : "单步多组合并") +
    "得分翻倍。";
  return {
    kind: "deliver" as const,
    title: name,
    summary: name + " · " + source,
    requirements: request,
    assumptions: [rule],
    html: `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title>
<style>*{box-sizing:border-box}body{margin:0;background:${dark ? "#101723" : warm ? "#f7ecde" : "#edf5f3"};color:${dark ? "white" : "#13293c"};font:15px/1.6 system-ui}main{max-width:475px;margin:auto;padding:4vh 18px}header,section{display:flex;align-items:center;justify-content:space-between}h1{margin:0;font-size:32px}small{font-size:12px;opacity:.72}button{font:inherit;border:0;border-radius:18px;background:#19425c;color:white;padding:8px 16px}#board{display:grid;grid-template-columns:repeat(${width},1fr);gap:6px;padding:9px;background:#72839630;border-radius:19px;touch-action:none;user-select:none;margin:15px 0}b{display:grid;place-items:center;aspect-ratio:1;border-radius:12px;background:#8899aa26;font-size:clamp(16px,5vw,25px);color:white}output{font-size:24px;font-weight:bold}</style></head>
<body><main><header><h1>${name}</h1><div>得分 <output>0</output></div></header><p>滑动棋盘或按方向键，同值相遇合并。${rule}</p><section><span id="status" role="status"></span><button>重新开始</button></section><div id="board"></div><small>${source}</small></main><script>
const board=document.querySelector('#board'),w=${width},h=5,challenge=${challenge};
let cells,turn,points,collected,last,over,start;
function draw(){
 document.querySelector('output').textContent=points;
 document.querySelector('#status').textContent=(over?(!challenge&&collected>=3?'收集成功！':'本局结束 · '):'')+'第 '+turn+' 步'+(challenge?' / 30':' · 收集 '+collected+'/3');
 board.replaceChildren(...cells.map(n=>{const b=document.createElement('b');if(n){b.textContent=n;b.style.background='hsl('+((${hue}+Math.log2(n)*23)%360)+' 61% '+(31+Math.log2(n)%4*3)+'%)'}return b}))
}
function reset(){cells=Array(w*h).fill(0);cells[0]=cells[1]=2;cells[w+1]=4;turn=points=collected=last=0;over=false;draw()}
function move(key){
 if(over)return;
 const vertical=key==='Up'||key==='Down',reverse=key==='Right'||key==='Down',next=cells.slice();
 let count=0,gain=0;
 for(let line=0;line<(vertical?w:h);line++){
 const ids=Array.from({length:vertical?h:w},(_,i)=>vertical?i*w+line:line*w+i);
 if(reverse)ids.reverse();
 const a=ids.map(i=>cells[i]).filter(Boolean),out=[];
 for(let i=0;i<a.length;i++){let n=a[i];if(n===a[i+1]){i++;count++;n*=2;gain+=n;if(n===64)collected++}out.push(n)}
 ids.forEach((id,i)=>next[id]=out[i]||0)
 }
 if(next.every((n,i)=>n===cells[i]))return;
 points+=gain*((${bonus === "chain" ? "last>0" : "count>1"})?2:1);last=count;turn++;cells=next;
 const empty=cells.flatMap((n,i)=>n?[]:[i]);cells[empty[Math.floor(Math.random()*empty.length)]]=turn%${spawn}===0?4:2;
 over=(challenge?turn>=30:collected>=3)||!cells.some((n,i)=>!n||(i%w<w-1&&cells[i+1]===n)||cells[i+w]===n);
 draw()
}
document.addEventListener('keydown',e=>{if(/^Arrow(Left|Right|Up|Down)$/.test(e.key)){e.preventDefault();move(e.key.slice(5))}});
board.addEventListener('pointerdown',e=>{board.setPointerCapture(e.pointerId);start=[e.clientX,e.clientY]});
board.addEventListener('pointerup',e=>{if(!start)return;const x=e.clientX-start[0],y=e.clientY-start[1];start=null;if(Math.max(Math.abs(x),Math.abs(y))>16)move(Math.abs(x)>Math.abs(y)?x>0?'Right':'Left':y>0?'Down':'Up')});
document.querySelector('button').addEventListener('click',reset);reset()
</script></body></html>`,
  };
}
