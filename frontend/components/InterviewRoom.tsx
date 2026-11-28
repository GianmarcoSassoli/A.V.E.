"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { AgentManager, TtsProvider } from "@d-id/client-sdk";
import { getSttEngine, type SttEngine } from "@/lib/stt";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";
import type { Scenario } from "@/lib/scenarios";
import { BrandLink } from "@/components/BrandLink";

type ConnectionStatus = "disconnected" | "connecting" | "connected";
type Activity = "idle" | "listening" | "thinking" | "talking";
type ChatMessage = { id: string; role: "user" | "assistant"; content: string; opening?: boolean };
/** Per-turn timing, kept visible during the demo (MVP 10). */
type TurnLatency = { llmMs: number; replyMs: number; speakingMs?: number };
/** The emotion the backend gave the last reply; shown next to the latency while we tune it. */
type Emotion = { label: string; intensity: number };

type RespondResult = {
  response?: string;
  emotion?: Emotion;
  /** How D-ID should voice this reply (style, rate, pitch), or null for the agent's own voice. */
  voice?: TtsProvider | null;
  meta?: { llm_ms: number; server_ms: number; source: string };
  error?: { message: string };
};

let messageCounter = 0;
const nextId = () => `m${++messageCounter}`;

// OpenAI (through the Flask backend) writes every patient reply. D-ID only animates
// and speaks it: each case has its own D-ID agent (face + voice), served with the case.
export default function InterviewRoom({ scenario }: { scenario: Scenario }) {
  // Two stacked videos: the idle loop always plays underneath and the live WebRTC
  // stream fades in on top while the patient talks. Swapping one element's source
  // made the browser reset it on every turn, which flickered and froze.
  const videoRef = useRef<HTMLVideoElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const managerRef = useRef<AgentManager | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  const turnStartRef = useRef<number | null>(null);

  const avatar = scenario.avatar;
  const agentName = scenario.patientName;
  const [connection, setConnection] = useState<ConnectionStatus>("disconnected");
  const [activity, setActivity] = useState<Activity>("idle");
  const [poster, setPoster] = useState("");
  const [liveVisible, setLiveVisible] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latency, setLatency] = useState<TurnLatency | null>(null);
  const [emotion, setEmotion] = useState<Emotion | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const connected = connection === "connected";
  const listening = activity === "listening";

  const pushMessage = useCallback((message: ChatMessage) => {
    messagesRef.current = [...messagesRef.current, message];
    setMessages(messagesRef.current);
  }, []);

  const disconnect = useCallback(async () => {
    sttRef.current?.stop();
    sttRef.current = null;

    const manager = managerRef.current;
    if (manager) await manager.disconnect().catch(() => undefined);
    managerRef.current = null;

    streamRef.current = null;
    if (liveVideoRef.current) liveVideoRef.current.srcObject = null;
    setLiveVisible(false);
    setConnection("disconnected");
    setActivity("idle");
  }, []);

  useEffect(() => {
    return () => {
      void managerRef.current?.disconnect();
    };
  }, []);

  // Loads the agent's details (avatar thumbnail, idle video) without opening the
  // real-time stream; connect() opens the stream later.
  const createManager = useCallback(async () => {
    if (!avatar) throw new Error("This case has no avatar.");
    const did = await import("@d-id/client-sdk");
    // Talks/Clips streams only carry video while the agent speaks. In between the
    // live layer is hidden and the idle loop underneath keeps the patient breathing.
    const attachLive = (stream: MediaStream) => {
      const live = liveVideoRef.current;
      if (!live || live.srcObject === stream) return;
      live.srcObject = stream;
      void live.play().catch(() => undefined);
    };
    // Reveal the live layer only once it shows a new frame, so the last frame of
    // the previous answer never flashes up.
    const showLive = () => {
      const live = liveVideoRef.current as
        | (HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number })
        | null;
      if (!live) return;
      void live.play().catch(() => undefined);
      if (live.requestVideoFrameCallback) live.requestVideoFrameCallback(() => setLiveVisible(true));
      else setLiveVisible(true);
    };
    const showIdle = () => setLiveVisible(false);
    const markSpeaking = () => {
      const started = turnStartRef.current;
      if (started === null) return;
      turnStartRef.current = null;
      const speakingMs = Math.round(performance.now() - started);
      setLatency((current) => (current ? { ...current, speakingMs } : current));
    };
    return did.createAgentManager(avatar.agentId, {
      auth: { type: "key", clientKey: avatar.clientKey },
      callbacks: {
        onSrcObjectReady(stream) {
          streamRef.current = stream;
          attachLive(stream);
          // The page-load effect normally starts the idle loop; cover the case where
          // "Start session" was clicked before it finished.
          const idleVideo = videoRef.current;
          const idle = managerRef.current?.agent.idle_video;
          if (idleVideo && idle && !idleVideo.src) {
            idleVideo.src = idle;
            void idleVideo.play().catch(() => undefined);
          }
          if (managerRef.current?.agent.avatar.type === "expressive") showLive();
          else showIdle();
        },
        onVideoStateChange(state) {
          if (state === did.StreamingState.Start) {
            showLive();
            markSpeaking();
            setActivity("talking");
          } else {
            showIdle();
            setActivity((current) => (current === "listening" ? current : "idle"));
          }
        },
        onConnectionStateChange(state, reason) {
          if (state === "connected") setConnection("connected");
          if (["closed", "completed", "disconnected", "fail"].includes(state)) {
            setConnection("disconnected");
            setActivity("idle");
          }
          if (state === "fail") {
            setError(reason || "The D-ID real-time connection failed.");
          }
        },
        onAgentActivityStateChange(state) {
          if (state === "TALKING") {
            markSpeaking();
            setActivity("talking");
          } else if (state === "LOADING") setActivity("thinking");
          else setActivity((current) => (current === "listening" ? current : "idle"));
        },
        onError(sdkError) {
          setError(sdkError.message || "The D-ID SDK reported an error.");
        },
      },
    });
  }, [avatar]);

  // Show the patient's avatar as soon as the page opens.
  useEffect(() => {
    if (!avatar) return;
    let cancelled = false;
    createManager()
      .then((manager) => {
        if (cancelled || managerRef.current) return;
        managerRef.current = manager;
        setPoster(manager.agent.thumbnail || "");
        // The thumbnail is a small cut-out without background, so it looks blurry when
        // scaled to the panel. Loop the idle video instead: full size, real background.
        const video = videoRef.current;
        const idle = manager.agent.idle_video;
        if (video && idle && !video.src) {
          video.src = idle;
          video.loop = true;
          video.muted = true;
          void video.play().catch(() => undefined);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Could not load the patient from D-ID.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [avatar, createManager]);

  /** Make the avatar say `line`, in the emotional `voice` when given. Without an avatar
   * the reply is shown as text only. */
  const speak = useCallback(async (line: string, voice?: TtsProvider | null) => {
    const manager = managerRef.current;
    if (!avatar || !manager) {
      setActivity("idle");
      return;
    }
    setActivity("thinking");
    if (!voice) {
      await manager.speak({ type: "text", input: line });
      return;
    }
    try {
      await manager.speak({ type: "text", input: line, provider: voice });
    } catch (caught) {
      // A style or voice D-ID rejects must not silence the patient: say it plainly.
      console.warn("D-ID rejected the emotional voice, speaking plainly instead.", voice, caught);
      await manager.speak({ type: "text", input: line });
    }
  }, [avatar]);

  const connect = useCallback(async () => {
    setConnection("connecting");
    setError(null);

    try {
      if (avatar) {
        const manager = managerRef.current ?? (await createManager());
        managerRef.current = manager;
        setPoster(manager.agent.thumbnail || "");
        await manager.connect();
      }
      setConnection("connected");

      // The patient opens the consultation with the case's opening line.
      if (messagesRef.current.length === 0 && scenario.openingLine) {
        pushMessage({ id: nextId(), role: "assistant", content: scenario.openingLine, opening: true });
        await speak(scenario.openingLine, avatar?.voice);
      }
    } catch (caught) {
      managerRef.current = null;
      setConnection("disconnected");
      setError(caught instanceof Error ? caught.message : "Could not connect to D-ID.");
    }
  }, [avatar, createManager, pushMessage, scenario.openingLine, speak]);

  const sendToPatient = useCallback(async (message: string) => {
    const cleanMessage = message.trim();
    if (!cleanMessage) return;

    // The backend adds the opening line itself, so only the turns after it are sent.
    const history = messagesRef.current
      .filter((item) => !item.opening)
      .map(({ role, content }) => ({ role, content }));

    setTranscript(cleanMessage);
    pushMessage({ id: nextId(), role: "user", content: cleanMessage });
    setActivity("thinking");
    setError(null);
    const started = performance.now();

    try {
      const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario_id: scenario.id, message: cleanMessage, history }),
      });
      const result = (await response.json().catch(() => ({}))) as RespondResult;
      if (!response.ok || !result.response) {
        throw new Error(result.error?.message ?? `The patient could not respond (${response.status}).`);
      }

      setLatency({ llmMs: result.meta?.llm_ms ?? 0, replyMs: Math.round(performance.now() - started) });
      setEmotion(result.emotion ?? null);
      turnStartRef.current = avatar ? started : null;
      pushMessage({ id: nextId(), role: "assistant", content: result.response });
      await speak(result.response, result.voice);
    } catch (caught) {
      turnStartRef.current = null;
      setActivity("idle");
      setError(caught instanceof Error ? caught.message : "The patient could not respond.");
    }
  }, [avatar, pushMessage, scenario.id, speak]);

  const startListening = useCallback(() => {
    setError(null);
    setTranscript("");

    // Transcribe in the browser, then send the text to the patient engine.
    const stt = getSttEngine("en-US", ({ text: finalText }) => {
      sttRef.current = null;
      if (finalText) void sendToPatient(finalText);
      else setActivity("idle");
    });

    if (!stt.isSupported()) {
      setError("Speech recognition is not supported here. Use Chrome or Edge, or type a message.");
      return;
    }

    sttRef.current = stt;
    stt.start({
      onPartial: setTranscript,
      onError(message) {
        setError(message);
        setActivity("idle");
      },
    });
    setActivity("listening");
  }, [sendToPatient]);

  const stopListening = useCallback(() => {
    sttRef.current?.stop();
    sttRef.current = null;
  }, []);

  const submitText = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const message = text;
      setText("");
      void sendToPatient(message);
    },
    [sendToPatient, text],
  );

  const activityLabel = {
    idle: "Ready",
    listening: "Listening",
    thinking: "Preparing response",
    talking: "Patient speaking",
  }[activity];

  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const latencyLabel = latency
    ? [
        `OpenAI ${seconds(latency.llmMs)}`,
        `reply ${seconds(latency.replyMs)}`,
        ...(latency.speakingMs !== undefined ? [`speaking after ${seconds(latency.speakingMs)}`] : []),
        ...(emotion ? [`voice ${emotion.label} ${emotion.intensity.toFixed(1)}`] : []),
      ].join(" · ")
    : null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <BrandLink />
        <div className="session-meta">
          <Link className="back-link" href="/">
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M12 5l-5 5 5 5" />
            </svg>
            All patients
          </Link>
          <span
            className={`connection connection-${connection}`}
            role="status"
          >
            <span className="status-dot" />
            {connection}
          </span>
        </div>
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">Patient interview</p>
          <h1>{scenario.patientName}</h1>
          <div className="intro-meta">
            <span className={`difficulty difficulty-${scenario.difficulty}`}>
              {DIFFICULTY_LABEL[scenario.difficulty]}
            </span>
            {scenario.uploaded && <span className="uploaded-badge">Uploaded</span>}
            <span>{scenario.ageLabel} · <span className="capitalize">{scenario.sex}</span></span>
          </div>
        </div>
        <p className="intro-copy">
          <strong>Your task.</strong> {scenario.task} Ask clear questions, listen closely, and
          follow the details that matter.
        </p>
      </section>

      <div className="workspace">
        <section className="patient-card" aria-label="Virtual patient">
          <div className="patient-card-header">
            <div>
              <span className="section-kicker">Virtual patient</span>
              <h2>{agentName}</h2>
            </div>
            {connected && (
              <span className={`activity activity-${activity}`} aria-live="polite">
                <span className="activity-pulse" />
                {activityLabel}
              </span>
            )}
          </div>
          {latencyLabel && (
            <p className="turn-latency" aria-live="polite">
              Last turn: {latencyLabel}
            </p>
          )}

          <div className="video-frame">
            <video ref={videoRef} poster={poster || undefined} autoPlay muted loop playsInline />
            <video
              ref={liveVideoRef}
              className={`live-video ${liveVisible ? "live-video-visible" : ""}`}
              autoPlay
              playsInline
            />
            {!poster && !connected && (
              <div className="video-empty">
                <span className="avatar-placeholder" aria-hidden="true">
                  <svg viewBox="0 0 48 48" fill="none">
                    <circle cx="24" cy="18" r="8" />
                    <path d="M10 40c1.8-8 6.5-12 14-12s12.2 4 14 12" />
                  </svg>
                </span>
                <strong>{avatar ? "Your patient will appear here" : "No avatar for this case yet"}</strong>
                <span>{avatar ? "Connect when you are ready to begin." : "The interview runs as text chat."}</span>
              </div>
            )}
            <div className="video-vignette" />
          </div>

          <div className="patient-actions">
            {!connected ? (
              <button
                className="button button-primary connect-button"
                onClick={() => void connect()}
                disabled={connection === "connecting"}
              >
                {connection === "connecting" ? (
                  <span className="spinner" aria-hidden="true" />
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M8 5v14l11-7L8 5Z" />
                  </svg>
                )}
                {connection === "connecting" ? "Connecting patient…" : "Start session"}
              </button>
            ) : (
              <>
                <button
                  className={`button talk-button ${listening ? "recording" : ""}`}
                  onClick={() => void (listening ? stopListening() : startListening())}
                  disabled={activity === "thinking" || activity === "talking"}
                  aria-pressed={listening}
                >
                  <span className="mic-icon" aria-hidden="true">
                    {listening ? (
                      <svg viewBox="0 0 24 24" fill="none"><rect x="7" y="7" width="10" height="10" rx="2" /></svg>
                    ) : (
                      <svg viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" /></svg>
                    )}
                  </span>
                  <span>
                    <strong>{listening ? "Stop listening" : "Talk to patient"}</strong>
                    <small>{listening ? "Finish your question" : "Press to start speaking"}</small>
                  </span>
                </button>
                <button className="button button-quiet" onClick={() => void disconnect()}>
                  End session
                </button>
              </>
            )}
          </div>
        </section>

        <aside className="conversation-card" aria-label="Conversation">
          <div className="conversation-header">
            <div>
              <span className="section-kicker">Session notes</span>
              <h2>Conversation</h2>
            </div>
            <span className="privacy-note">
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <rect x="4" y="8" width="12" height="9" rx="2" />
                <path d="M7 8V6a3 3 0 0 1 6 0v2" />
              </svg>
              Private session
            </span>
          </div>

          <div className="conversation-body" aria-live="polite">
            {messages.length > 0 ? (
              <div className="messages">
                {messages.slice(-8).map((message) => (
                  <article className={`message message-${message.role ?? "assistant"}`} key={message.id}>
                    <div className="message-author">
                      <span className="message-avatar">
                        {message.role === "user" ? "Y" : agentName.charAt(0).toUpperCase()}
                      </span>
                      <strong>{message.role === "user" ? "You" : agentName}</strong>
                    </div>
                    <p>{message.content}</p>
                  </article>
                ))}
              </div>
            ) : (
              <div className="conversation-empty">
                <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
                  <path d="M6 7h20v14H13l-7 5V7Z" />
                  <path d="M11 12h10M11 16h7" />
                </svg>
                <strong>Your conversation will appear here</strong>
                <p>Begin with an open question, then follow up on what the patient tells you.</p>
              </div>
            )}
          </div>

          {transcript && (
            <div className="live-transcript">
              <span className="transcript-label">
                {listening && <span className="live-dot" />}
                {listening ? "Hearing you" : "Last question"}
              </span>
              <p>{transcript}</p>
            </div>
          )}

          <form className="composer" onSubmit={submitText}>
            <label className="sr-only" htmlFor="message-input">Message to patient</label>
            <input
              id="message-input"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={connected ? "Type a question…" : "Connect to begin the interview"}
              disabled={!connected}
            />
            <button
              className="send-button"
              type="submit"
              disabled={!connected || !text.trim()}
              aria-label="Send message"
            >
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="m4 4 17 8-17 8 3-8-3-8Z" /><path d="M7 12h14" />
              </svg>
            </button>
          </form>
        </aside>
      </div>

      {!avatar && (
        <div className="notice notice-warning" role="status">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
          </svg>
          <div>
            <strong>Text-only interview</strong>
            <p>This case has no D-ID avatar yet. Its avatar is created when the case is approved; for the built-in case run <code>.venv/bin/python -m ave_engine.avatars</code> in <code>backend/</code>.</p>
          </div>
        </div>
      )}
      {error && (
        <div className="notice notice-error" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 17h.01" />
          </svg>
          <div><strong>Something went wrong</strong><p>{error}</p></div>
        </div>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
