import Router from "router";
import type express from "express";
import { HttpError } from "./runner.js";

// Use Express 5's own router for matching, middleware order and async errors.
export function fetchRouter() {
  const router = Router() as unknown as express.Express;
  const bodies = new WeakMap<express.Request, Request>();
  function parser(
    type: RegExp,
    limit: number,
    raw = false,
  ): express.RequestHandler {
    return async (req, _res, next) => {
      if (!type.test(req.get("content-type") ?? "")) return next();
      const request = bodies.get(req)!;
      if (Number(request.headers.get("content-length")) > limit)
        throw new HttpError(413, "上传内容过大");
      const chunks: Buffer[] = [];
      let length = 0;
      const reader = request.body?.getReader();
      if (reader)
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if ((length += value.byteLength) > limit) {
            void reader.cancel();
            throw new HttpError(413, "上传内容过大");
          }
          chunks.push(Buffer.from(value));
        }
      const bytes = Buffer.concat(chunks);
      try {
        req.body = raw ? bytes : length ? JSON.parse(bytes.toString()) : {};
      } catch {
        throw new HttpError(400, "输入格式不正确");
      }
      next();
    };
  }
  function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set("x-atoms-origin", url.origin);
    let close: (() => void) | undefined;
    const req = {
      method: request.method,
      url: url.pathname + url.search,
      path: url.pathname,
      ip: headers.get("cf-connecting-ip"),
      headers: Object.fromEntries(headers),
      get: (key: string) => headers.get(key) ?? undefined,
      query: Object.fromEntries(url.searchParams),
      on: (event: string, fn: () => void) => {
        if (event === "close") close = fn;
      },
    } as unknown as express.Request;
    bodies.set(req, request);
    return new Promise((resolve) => {
      const out = new Headers();
      let status = 200;
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      let cancelled = false;
      const res = {
        locals: {},
        headersSent: false,
        set(key: string | Record<string, string>, value?: string) {
          if (typeof key === "string") out.set(key, value!);
          else for (const [k, v] of Object.entries(key)) out.set(k, v);
          return this;
        },
        status(code: number) {
          status = code;
          return this;
        },
        cookie(key: string, value: string, options: { maxAge?: number }) {
          out.append(
            "Set-Cookie",
            key +
              "=" +
              encodeURIComponent(value) +
              "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
              Math.floor((options.maxAge ?? 0) / 1000) +
              (url.protocol === "https:" ? "; Secure" : ""),
          );
          return this;
        },
        clearCookie(key: string) {
          return this.cookie(key, "", {});
        },
        send(body: string | ReadableStream) {
          this.headersSent = true;
          resolve(
            new Response(request.method === "HEAD" ? null : body, {
              status,
              headers: out,
            }),
          );
        },
        json(value: unknown) {
          out.set("Content-Type", "application/json; charset=utf-8");
          this.send(JSON.stringify(value));
        },
        flushHeaders() {
          out.delete("Connection");
          this.send(
            new ReadableStream<Uint8Array>({
              start(c) {
                stream = c;
              },
              cancel() {
                cancelled = true;
                close?.();
              },
            }),
          );
        },
        write(text: string) {
          if (!cancelled) stream?.enqueue(new TextEncoder().encode(text));
        },
        end() {
          if (!cancelled) stream?.close();
        },
      };
      router(req, res as unknown as express.Response, () =>
        res.status(404).json({ error: "接口不存在。" }),
      );
      if (request.method === "HEAD") close?.();
    });
  }
  return {
    router,
    handle,
    json: parser(/^application\/json(?:;|$)/i, 32768),
    raw: parser(/^audio\//i, 2 * 1024 * 1024, true),
  };
}
