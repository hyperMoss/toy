import { useEffect, useRef, useState } from "react";
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: (e: { results: SpeechRecognitionResultList }) => void;
  onerror: () => void;
  onend: () => void;
};
type Engine = new () => Recognition;
export function VoiceComposer({
  asr,
  send,
}: {
  asr: boolean;
  send: (text: string, id?: string) => void;
}) {
  const [text, set] = useState(""),
    [stage, edit] = useState<string | null>(null),
    [notice, warn] = useState(""),
    [listening, listen] = useState(false);
  const session = useRef(""),
    stop = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      session.current = "";
      stop.current?.();
    },
    [],
  );
  async function start() {
    const id = (session.current = crypto.randomUUID());
    warn("");
    listen(true);
    let ended = false;
    stop.current = () => {
      ended = true;
    };
    function finish() {
      if (session.current === id) {
        listen(false);
        stop.current = null;
      }
    }
    function fail() {
      if (session.current === id) {
        finish();
        warn("当前环境暂不支持语音识别，请直接文字输入");
      }
    }
    try {
      const w = window as Window & {
        SpeechRecognition?: Engine;
        webkitSpeechRecognition?: Engine;
      };
      const Engine = w.SpeechRecognition || w.webkitSpeechRecognition;
      if (
        Engine &&
        !(asr && window.MediaRecorder && navigator.mediaDevices?.getUserMedia)
      ) {
        const sr = new Engine();
        sr.lang = "zh-CN";
        sr.continuous = false;
        sr.interimResults = true;
        let final = false;
        sr.onresult = (e) => {
          if (session.current !== id || final) return;
          const result = e.results[0];
          edit(result[0].transcript);
          final = result.isFinal;
          if (final) finish();
        };
        sr.onerror = fail;
        sr.onend = finish;
        stop.current = () => sr.stop();
        sr.start();
      } else if (asr && window.MediaRecorder) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        const release = () => stream.getTracks().forEach((t) => t.stop());
        if (ended || session.current !== id) {
          release();
          finish();
          return;
        }
        try {
          const recorder = new MediaRecorder(stream),
            chunks: Blob[] = [];
          recorder.ondataavailable = (e) => chunks.push(e.data);
          let timer: ReturnType<typeof setTimeout>;
          recorder.onstop = async () => {
            clearTimeout(timer);
            release();
            if (session.current !== id) return;
            try {
              const body = new Blob(chunks, { type: recorder.mimeType });
              if (body.size > 2 * 1024 * 1024) {
                finish();
                warn("录音超过 2 MB，请缩短录音。");
                return;
              }
              const res = await fetch("/api/asr/transcribe", {
                method: "POST",
                body,
              });
              if (!res.ok) {
                if (session.current !== id) return;
                finish();
                warn(
                  res.status === 429
                    ? "语音转写次数已达上限，请稍后重试或输入文字。"
                    : "远端转写失败，请重试或输入文字。",
                );
                return;
              }
              const data = await res.json();
              if (session.current === id) edit(data.text);
              finish();
            } catch {
              fail();
            }
          };
          stop.current = () => {
            if (recorder.state === "recording") recorder.stop();
          };
          recorder.start();
          timer = setTimeout(stop.current, 30000);
        } catch {
          release();
          fail();
        }
      } else fail();
    } catch {
      fail();
    }
  }
  function submit() {
    if (text.trim()) {
      send(text.trim());
      set("");
    }
  }
  function discard() {
    session.current = "";
    stop.current?.();
    stop.current = null;
    listen(false);
    edit(null);
  }
  return (
    <div className="voice">
      {stage !== null && !listening ? (
        <div className="sheet">
          <label>
            确认语音内容
            <textarea value={stage} onChange={(e) => edit(e.target.value)} />
          </label>
          <button
            className="accent"
            disabled={!stage.trim()}
            onClick={() => {
              const id = session.current;
              if (id) {
                discard();
                send(stage.trim(), id);
              }
            }}
          >
            确认执行
          </button>
          <button onClick={discard}>取消</button>
        </div>
      ) : (
        <>
          {[
            "最近在投简历，想知道投到哪一步了",
            "以后进到这里，就加一条面试准备任务",
            "手机上用列表，刚才的规则保留",
          ].map((t) => (
            <button key={t} onClick={() => set(t)}>
              {t}
            </button>
          ))}
          <textarea
            aria-label="描述应用需求"
            placeholder="描述想法，或告诉我刚才的操作…"
            value={text}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {asr && (
            <small>录音将发送至远端语音服务转写，确认后才执行操作。</small>
          )}
          <button
            style={{ touchAction: "none" }}
            aria-pressed={listening}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              void start();
            }}
            onPointerUp={() => stop.current?.()}
            onPointerCancel={discard}
            onClick={(e) => {
              if (!e.detail) listening ? stop.current?.() : void start();
            }}
          >
            {listening ? "结束录音" : "按住说话"}
          </button>
          <button className="accent" disabled={!text.trim()} onClick={submit}>
            发送
          </button>
        </>
      )}
      {notice && <p role="alert">{notice}</p>}
    </div>
  );
}
