import { parse, serialize } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
type Node = DefaultTreeAdapterMap["node"];
const forbidden = new Set([
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "base",
  "form",
  "input",
  "textarea",
  "select",
  "link",
  "foreignObject",
]);
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'";
const managedMeta = `<meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">`;
export function sourceHtml(html: string) {
  return html.replace(managedMeta, "");
}

export function prepareHtml(raw: string) {
  if (Buffer.byteLength(raw) > 120000)
    throw new Error("页面超过大小限制，请减少内容。");
  if (
    !/<!doctype\s+html/i.test(raw) ||
    !/<html[\s>]/i.test(raw) ||
    !/<body[\s>]/i.test(raw)
  )
    throw new Error("需要包含 doctype、html 和 body 的完整网页。");
  const doc = parse(raw);
  const walk = (node: Node) => {
    if ("tagName" in node) {
      const tag = node.tagName;
      if (forbidden.has(tag)) throw new Error(`首版不支持 ${tag} 元素。`);
      for (const attr of node.attrs) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim();
        if (
          name === "http-equiv" ||
          name.startsWith("on") ||
          name === "srcdoc" ||
          name === "action" ||
          name === "formaction" ||
          name === "ping" ||
          name === "srcset"
        )
          throw new Error(
            `不支持 ${name} 属性，请使用内置脚本和普通展示内容。`,
          );
        if (name === "href" && !value.startsWith("#"))
          throw new Error("首版链接只支持页面内锚点。");
        if (
          name === "src" &&
          !(
            tag === "img" &&
            /^data:image\/(png|jpeg|webp|gif);base64,/i.test(value)
          )
        )
          throw new Error("请使用内置图形，不要加载外部资源。");
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(walk);
    if ("content" in node) walk(node.content as Node);
  };
  walk(doc);
  return serialize(doc).replace(/<head>/i, `<head>${managedMeta}`);
}
