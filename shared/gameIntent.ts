// Keep tracker commands (e.g. 游戏公司职位列表) outside the creation path.
export function isGameRequest(text: string) {
  return (
    !/不要做|不想做|别做|不做|不用做|取消|不是|游戏公司|游戏行业|游戏岗位|游戏职位|游戏清单|游戏列表|游戏官网|游戏介绍|游戏展示/.test(
      text,
    ) &&
    /^(?:[^。！？]{0,40}?(?:做|写|开发|生成|设计|创建|制作|搭建|想要|来)[^。！？]{0,60}游戏|(?:小|网页|互动|数字合并)?游戏$)/.test(
      text,
    )
  );
}

export function isMergeGame(text: string) {
  return (
    isGameRequest(text) && /数字合并|合并数字|数字合成|合成数字|2048/.test(text)
  );
}
