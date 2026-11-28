"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { AgentManager, Message } from "@d-id/client-sdk";
import { getSttEngine, type SttEngine } from "@/lib/stt";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import type { Scenario } from "@/lib/scenarios";
import { BrandLink } from "@/components/BrandLink";

type ConnectionStatus =
  | "not configured"
  | "disconnected"
  | "connecting"
  | "connected";
type Activity = "idle" | "listening" | "thinking" | "talking";

const AGENT_ID = process.env.NEXT_PUBLIC_DID_AGENT_ID ?? "";
const CLIENT_KEY = process.env.NEXT_PUBLIC_DID_CLIENT_KEY ?? "";
const BACKEND_API_URL = (
  process.env.NEXT_PUBLIC_BACKEND_API_URL ?? "http://127.0.0.1:5001"
).replace(/\/$/, "");

export default function InterviewRoom({ scenario }: { scenario: Scenario }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const managerRef = useRef<AgentManager | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const microphoneRef = useRef<MediaStream | null>(null);

  const [connection, setConnection] = useState<ConnectionStatus>(
    AGENT_ID && CLIENT_KEY ? "disconnected" : "not configured",
  );
  const [activity, setActivity] = useState<Activity>("idle");
  const agentName = scenario.patientName;
  const [poster, setPoster] = useState("");
  const [transcript, setTranscript] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const configured = Boolean(AGENT_ID && CLIENT_KEY);
  const connected = connection === "connected";
  const listening = activity === "listening";

  const releaseMicrophone = useCallback(() => {
    microphoneRef.current?.getTracks().forEach((track) => track.stop());
    microphoneRef.current = null;
  }, []);

  const disconnect = useCallback(async () => {
    sttRef.current?.stop();
    sttRef.current = null;

    const manager = managerRef.current;
    if (microphoneRef.current && manager) {
      await manager.unpublishMicrophoneStream().catch(() => undefined);
    }
    releaseMicrophone();

    if (manager) await manager.disconnect().catch(() => undefined);
    managerRef.current = null;

    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current.removeAttribute("src");
      videoRef.current.load();
    }
    setConnection(configured ? "disconnected" : "not configured");
    setActivity("idle");
  }, [configured, releaseMicrophone]);

  useEffect(() => {
    return () => {
      releaseMicrophone();
      void managerRef.current?.disconnect();
    };
  }, [releaseMicrophone]);

  // Loads the agent's details (name, avatar thumbnail) without opening the
  // real-time stream; connect() opens the stream later.
  const createManager = useCallback(async () => {
    const did = await import("@d-id/client-sdk");
    // Talks/Clips streams only carry video while the agent speaks. In between we
    // loop the agent's idle video so the patient keeps breathing and blinking.
    const showLive = () => {
      const video = videoRef.current;
      if (!video || !streamRef.current) return;
      video.removeAttribute("src");
      video.loop = false;
      video.muted = false;
      video.srcObject = streamRef.current;
      void video.play().catch(() => undefined);
    };
    const showIdle = () => {
      const video = videoRef.current;
      const idle = managerRef.current?.agent.idle_video;
      if (!video || !idle) return;
      video.srcObject = null;
      video.src = idle;
      video.loop = true;
      video.muted = true;
      void video.play().catch(() => undefined);
    };
    return did.createAgentManager(AGENT_ID, {
        auth: { type: "key", clientKey: CLIENT_KEY },
        callbacks: {
          onSrcObjectReady(stream) {
            streamRef.current = stream;
            if (managerRef.current?.agent.avatar.type === "expressive") showLive();
            else showIdle();
          },
          onVideoStateChange(state) {
            if (state === did.StreamingState.Start) {
              showLive();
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
            if (state === "TALKING") setActivity("talking");
            else if (state === "LOADING" || state === "TOOL_ACTIVE") {
              setActivity("thinking");
            } else setActivity((current) => (current === "listening" ? current : "idle"));
          },
          onNewMessage(nextMessages) {
            setMessages([...nextMessages]);
          },
          onError(sdkError) {
            setError(sdkError.message || "The D-ID SDK reported an error.");
          },
        },
      });
  }, []);

  // Show the patient's avatar as soon as the page opens.
  useEffect(() => {
    if (!configured) return;
    let cancelled = false;
    createManager()
      .then((manager) => {
        if (cancelled || managerRef.current) return;
        managerRef.current = manager;
        setPoster(manager.agent.thumbnail || "");
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Could not load the patient from D-ID.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [configured, createManager]);

  const connect = useCallback(async () => {
    if (!configured) {
      setError(
        "Add NEXT_PUBLIC_DID_AGENT_ID and NEXT_PUBLIC_DID_CLIENT_KEY to .env.local, then restart the server.",
      );
      return;
    }

    setConnection("connecting");
    setError(null);

    try {
      const manager = managerRef.current ?? (await createManager());
      managerRef.current = manager;
      setPoster(manager.agent.thumbnail || "");
      await manager.connect();
      setConnection("connected");

      // The SDK never speaks the greeting itself. For our patients the greeting is
      // the chief complaint, so the patient opens the consultation. Expressive (V4)
      // agents may greet on their own, so skip those to avoid saying it twice.
      const greeting = manager.agent.greetings?.[0];
      if (greeting && manager.agent.avatar.type !== "expressive") {
        setActivity("thinking");
        await manager.speak({ type: "text", input: greeting });
      }
    } catch (caught) {
      managerRef.current = null;
      setConnection("disconnected");
      setError(caught instanceof Error ? caught.message : "Could not connect to D-ID.");
    }
  }, [configured, createManager]);

  const sendToAgent = useCallback(async (message: string) => {
    const cleanMessage = message.trim();
    const manager = managerRef.current;
    if (!manager || !cleanMessage) return;

    setTranscript(cleanMessage);
    setActivity("thinking");
    setError(null);

    try {
      const response = await fetch(`${BACKEND_API_URL}/api/v1/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scenario_id: scenario.id,
          message: cleanMessage,
        }),
      });

      const payload = (await response.json()) as {
        response?: string;
        error?: { message?: string };
      };

      if (!response.ok || !payload.response) {
        throw new Error(payload.error?.message || "The patient engine could not respond.");
      }

      const patientResponse = payload.response;
      const messageId = crypto.randomUUID();
      setMessages((current) => [
        ...current,
        { id: `${messageId}-user`, role: "user", content: cleanMessage },
        { id: `${messageId}-patient`, role: "assistant", content: patientResponse },
      ]);

      await manager.speak({ type: "text", input: patientResponse });
    } catch (caught) {
      setActivity("idle");
      setError(caught instanceof Error ? caught.message : "The patient could not respond.");
    }
  }, [scenario.id]);

  const startListening = useCallback(async () => {
    const manager = managerRef.current;
    if (!manager) return;

    setError(null);
    setTranscript("");

    // Transcribe in the browser, send the text to Flask, then make the avatar
    // speak the exact patient response returned by our engine.
    const stt = getSttEngine("en-US", ({ text: finalText }) => {
      sttRef.current = null;
      void sendToAgent(finalText);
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
  }, [releaseMicrophone, sendToAgent]);

  const stopListening = useCallback(async () => {
    const manager = managerRef.current;
    if (!manager) return;

    if (microphoneRef.current) {
      await manager.unpublishMicrophoneStream().catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not close the microphone.");
      });
      releaseMicrophone();
      setActivity("thinking");
      return;
    }

    sttRef.current?.stop();
    sttRef.current = null;
  }, [releaseMicrophone]);

  const submitText = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const message = text;
      setText("");
      void sendToAgent(message);
    },
    [sendToAgent, text],
  );

  const activityLabel = {
    idle: "Ready",
    listening: "Listening",
    thinking: "Preparing response",
    talking: "Patient speaking",
  }[activity];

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
            className={`connection connection-${connection.replace(" ", "-")}`}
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
            <span>{scenario.age} · <span className="capitalize">{scenario.sex}</span></span>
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

          <div className="video-frame">
            <video ref={videoRef} poster={poster || undefined} autoPlay playsInline />
            {!poster && !connected && (
              <div className="video-empty">
                <span className="avatar-placeholder" aria-hidden="true">
                  <svg viewBox="0 0 48 48" fill="none">
                    <circle cx="24" cy="18" r="8" />
                    <path d="M10 40c1.8-8 6.5-12 14-12s12.2 4 14 12" />
                  </svg>
                </span>
                <strong>Your patient will appear here</strong>
                <span>Connect when you are ready to begin.</span>
              </div>
            )}
            <div className="video-vignette" />
          </div>

          <div className="patient-actions">
            {!connected ? (
              <button
                className="button button-primary connect-button"
                onClick={() => void connect()}
                disabled={!configured || connection === "connecting"}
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

      {!configured && (
        <div className="notice notice-warning" role="alert">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />
          </svg>
          <div>
            <strong>Complete the D-ID setup</strong>
            <p>Add your agent ID and browser client key to <code>.env.local</code>, then restart <code>npm run dev</code>.</p>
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
