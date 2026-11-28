"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { AgentManager, TtsProvider } from "@d-id/client-sdk";
import { getSttEngine, type SttEngine } from "@/lib/stt";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";
import type { Scenario } from "@/lib/scenarios";
import { BrandLink } from "@/components/BrandLink";
import FeedbackReportView from "@/components/FeedbackReport";
import { fetchFeedback, type FeedbackState, type FeedbackTurn } from "@/lib/feedback";

type ConnectionStatus = "disconnected" | "connecting" | "connected";
type Activity = "idle" | "listening" | "thinking" | "talking";
type ChatMessage = { id: string; role: "user" | "assistant"; content: string };
/** Per-turn timing retained in the console for diagnostics. */
type TurnLatency = { llmMs: number; replyMs: number; speakingMs?: number };
/** Emotion and intensity returned by the backend for voice delivery. */
type Emotion = { label: string; intensity: number };

type RespondResult = {
  response?: string;
  emotion?: Emotion;
  /** How D-ID should voice this reply (style, rate, pitch), or null for the agent's own voice. */
  voice?: TtsProvider | null;
  interview_session_id?: string;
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
  // The D-ID connection, opened as soon as the interview page opens, so the patient is
  // live before the student's first question; a loading cover hides the panel until it
  // is. Each open interview page holds one D-ID session: it is closed when the student
  // leaves the page or ends the session.
  const liveRef = useRef<Promise<AgentManager> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  // The backend keeps only disclosure levels and emotion for this active interview.
  const interviewSessionRef = useRef<string | null>(null);
  const turnStartRef = useRef<number | null>(null);
  const latencyRef = useRef<TurnLatency | null>(null);
  // Set when the student ends the session: late replies and speech results are dropped.
  const endedRef = useRef(false);
  const feedbackAbortRef = useRef<AbortController | null>(null);

  const avatar = scenario.avatar;
  const agentName = scenario.patientName;
  const [connection, setConnection] = useState<ConnectionStatus>("disconnected");
  const [activity, setActivity] = useState<Activity>("idle");
  const [poster, setPoster] = useState("");
  const [liveVisible, setLiveVisible] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const conversationRef = useRef<HTMLDivElement>(null);
  /** Follow new messages only while the student is at the bottom, not while reading back. */
  const followChatRef = useRef(true);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Transcript of the ended session; while set, the feedback report replaces the interview. */
  const [ended, setEnded] = useState<FeedbackTurn[] | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState>({ status: "loading" });
  /** Bumped by "Interview again" so the idle video loads again. */
  const [round, setRound] = useState(0);
  /** The idle loop is on screen and moving (not just loading or stalled). */
  const [idleMoving, setIdleMoving] = useState(false);
  /** Set when the D-ID connection failed: the cover then offers a retry or text only. */
  const [liveFailed, setLiveFailed] = useState<string | null>(null);
  /** True once the patient was live; a later drop then reconnects by itself. */
  const wasLiveRef = useRef(false);
  /** warmUp, for the page-load effect that runs before it is defined. */
  const warmUpRef = useRef<() => void>(() => undefined);

  const sessionOpen = connection !== "disconnected";
  const listening = activity === "listening";
  const hasStudentTurn = messages.some((message) => message.role === "user");

  const pushMessage = useCallback((message: ChatMessage) => {
    messagesRef.current = [...messagesRef.current, message];
    setMessages(messagesRef.current);
  }, []);

  const disconnect = useCallback(async () => {
    sttRef.current?.stop();
    sttRef.current = null;

    const manager = managerRef.current;
    managerRef.current = null;
    liveRef.current = null;
    if (manager) await manager.disconnect().catch(() => undefined);

    streamRef.current = null;
    if (liveVideoRef.current) liveVideoRef.current.srcObject = null;
    setLiveVisible(false);
    setConnection("disconnected");
    setActivity("idle");
  }, []);

  // Keep the latest message in view. A question the student just asked always scrolls
  // down; a patient reply only does if the student has not scrolled up to read.
  useEffect(() => {
    const body = conversationRef.current;
    if (!body || messages.length === 0) return;
    if (messages[messages.length - 1].role === "user") followChatRef.current = true;
    if (followChatRef.current) body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    endedRef.current = false;
    return () => {
      endedRef.current = true;
      sttRef.current?.stop();
      sttRef.current = null;
      void managerRef.current?.disconnect();
      feedbackAbortRef.current?.abort();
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
      if (latencyRef.current) {
        latencyRef.current = { ...latencyRef.current, speakingMs };
        console.info("[turn timing]", latencyRef.current);
      }
    };
    return did.createAgentManager(avatar.agentId, {
      auth: { type: "key", clientKey: avatar.clientKey },
      callbacks: {
        onSrcObjectReady(stream) {
          streamRef.current = stream;
          attachLive(stream);
          // The page-load effect normally starts the idle loop; cover the case where
          // the student started talking before it finished.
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
            liveRef.current = null;
            setConnection("disconnected");
            setActivity("idle");
          }
          if (state === "fail") {
            setLiveFailed(reason || "The D-ID real-time connection failed.");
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
          const message = sdkError.message || "The D-ID SDK reported an error.";
          // Before the patient was ever live, the loading cover shows it with a retry.
          if (wasLiveRef.current) setError(message);
          else setLiveFailed(message);
        },
      },
    });
  }, [avatar]);

  // Show the patient's avatar and connect to it as soon as the page opens.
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
        // Open the real-time connection right away, so the patient is live before
        // the student's first question.
        warmUpRef.current();
      })
      .catch((caught) => {
        if (!cancelled) {
          setLiveFailed(caught instanceof Error && caught.message ? caught.message : "Could not load the patient from D-ID.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [avatar, createManager, round]);

  /** The connected D-ID manager: opens the connection, or joins the attempt under way. */
  const startLive = useCallback(() => {
    if (!liveRef.current) {
      setConnection("connecting");
      const attempt = (async () => {
        const manager = managerRef.current ?? (await createManager());
        managerRef.current = manager;
        setPoster(manager.agent.thumbnail || "");
        await manager.connect();
        return manager;
      })().catch((caught: unknown) => {
        if (liveRef.current === attempt) liveRef.current = null;
        managerRef.current = null;
        setConnection("disconnected");
        throw caught;
      });
      liveRef.current = attempt;
    }
    return liveRef.current;
  }, [createManager]);

  /** Make the avatar say `line`, in the emotional `voice` when given. Waits for the D-ID
   * connection only if it is not open yet. Without an avatar the reply is text only. */
  const speak = useCallback(async (line: string, voice?: TtsProvider | null) => {
    if (!avatar) {
      setActivity("idle");
      return;
    }
    setActivity("thinking");
    let manager: AgentManager;
    try {
      manager = await startLive();
    } catch (caught) {
      setActivity("idle");
      setError(`The patient's video could not connect, so the answer is shown as text only. ${
        caught instanceof Error ? caught.message : ""
      }`.trim());
      return;
    }
    if (endedRef.current) return;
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
  }, [avatar, startLive]);

  /** Like a real consultation, the student speaks first: start connecting D-ID in the
   * background as soon as they start their turn. */
  const warmUp = useCallback(() => {
    if (!avatar || liveRef.current || endedRef.current) return;
    setLiveFailed(null);
    void startLive().catch((caught: unknown) => {
      if (endedRef.current) return;
      setLiveFailed(caught instanceof Error && caught.message ? caught.message : "Could not connect to D-ID.");
    });
  }, [avatar, startLive]);

  useEffect(() => {
    warmUpRef.current = warmUp;
  }, [warmUp]);

  // The patient is ready once the connection is open and the idle loop is moving.
  const avatarReady = Boolean(avatar) && connection === "connected" && idleMoving;
  const avatarLoading = Boolean(avatar) && !avatarReady && !liveFailed;
  useEffect(() => {
    if (avatarReady) wasLiveRef.current = true;
  }, [avatarReady]);

  // A dropped connection (e.g. a D-ID session timeout) reconnects by itself while the
  // page is open; a failed one waits for the student's retry.
  useEffect(() => {
    if (!avatar || ended || liveFailed || connection !== "disconnected" || !wasLiveRef.current) return;
    warmUp();
  }, [avatar, connection, ended, liveFailed, warmUp]);

  // Closing the tab or leaving the site does not unmount React: close the session too.
  useEffect(() => {
    const close = () => void managerRef.current?.disconnect();
    window.addEventListener("pagehide", close);
    return () => window.removeEventListener("pagehide", close);
  }, []);

  const retryLive = useCallback(() => {
    setLiveFailed(null);
    setError(null);
    warmUp();
  }, [warmUp]);

  const sendToPatient = useCallback(async (message: string) => {
    const cleanMessage = message.trim();
    if (!cleanMessage || endedRef.current) return;

    const history = messagesRef.current.map(({ role, content }) => ({ role, content }));

    setTranscript(cleanMessage);
    pushMessage({ id: nextId(), role: "user", content: cleanMessage });
    setActivity("thinking");
    setError(null);
    const started = performance.now();

    try {
      const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scenario_id: scenario.id,
          message: cleanMessage,
          history,
          interview_session_id: interviewSessionRef.current,
        }),
      });
      const result = (await response.json().catch(() => ({}))) as RespondResult;
      if (endedRef.current) return;
      if (!response.ok || !result.response) {
        throw new Error(result.error?.message ?? `The patient could not respond (${response.status}).`);
      }
      if (result.interview_session_id) interviewSessionRef.current = result.interview_session_id;

      latencyRef.current = {
        llmMs: result.meta?.llm_ms ?? 0,
        replyMs: Math.round(performance.now() - started),
      };
      turnStartRef.current = avatar ? started : null;
      pushMessage({ id: nextId(), role: "assistant", content: result.response });
      await speak(result.response, result.voice);
    } catch (caught) {
      if (endedRef.current) return;
      turnStartRef.current = null;
      setActivity("idle");
      setError(caught instanceof Error ? caught.message : "The patient could not respond.");
    }
  }, [avatar, pushMessage, scenario.id, speak]);

  const startListening = useCallback(() => {
    setError(null);
    setTranscript("");
    warmUp();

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
    setActivity("listening");
    stt.start({
      onPartial: setTranscript,
      onError(message) {
        sttRef.current = null;
        setError(message);
        setActivity("idle");
      },
    });
  }, [sendToPatient, warmUp]);

  const stopListening = useCallback(() => {
    // Keep the engine reference until onend delivers Chrome's final result.
    sttRef.current?.stop();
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

  const requestFeedback = useCallback(async (turns: FeedbackTurn[]) => {
    feedbackAbortRef.current?.abort();
    const controller = new AbortController();
    feedbackAbortRef.current = controller;
    setFeedback({ status: "loading" });
    const started = performance.now();
    try {
      const report = await fetchFeedback(scenario.id, turns, controller.signal);
      if (controller.signal.aborted) return;
      setFeedback({ status: "ready", report, totalMs: Math.round(performance.now() - started) });
    } catch (caught) {
      if (controller.signal.aborted) return;
      setFeedback({
        status: "error",
        message: caught instanceof Error ? caught.message : "The feedback could not be generated.",
      });
    }
  }, [scenario.id]);

  // Ends the interview: closes the D-ID session and shows the feedback report in place
  // of the interview right away, loading while the backend assesses the transcript.
  const endSession = useCallback(() => {
    endedRef.current = true;
    interviewSessionRef.current = null;
    turnStartRef.current = null;
    const turns: FeedbackTurn[] = messagesRef.current.map(({ role, content }) => ({
      role: role === "user" ? "student" : "patient",
      text: content,
    }));
    void disconnect();
    setError(null);
    setTranscript("");
    setEnded(turns);
    if (turns.some((turn) => turn.role === "student")) void requestFeedback(turns);
    else setFeedback({ status: "empty" });
  }, [disconnect, requestFeedback]);

  const retryFeedback = useCallback(() => {
    if (ended) void requestFeedback(ended);
  }, [ended, requestFeedback]);

  const restart = useCallback(() => {
    feedbackAbortRef.current?.abort();
    feedbackAbortRef.current = null;
    endedRef.current = false;
    interviewSessionRef.current = null;
    messagesRef.current = [];
    setMessages([]);
    setEnded(null);
    setFeedback({ status: "loading" });
    latencyRef.current = null;
    setTranscript("");
    setText("");
    setError(null);
    setLiveVisible(false);
    setIdleMoving(false);
    setLiveFailed(null);
    wasLiveRef.current = false;
    setRound((current) => current + 1);
  }, []);

  const activityLabel = {
    idle: "Waiting for you",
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
        </div>
      </header>

      {ended ? (
        <FeedbackReportView
          scenario={scenario}
          turns={ended}
          state={feedback}
          onRetry={retryFeedback}
          onRestart={restart}
        />
      ) : (
        <>
          <section className="intro">
            <div>
              <p className="eyebrow">Patient interview</p>
              <h1>{scenario.patientName}</h1>
              <div className="intro-meta">
                <span className={`difficulty difficulty-${scenario.difficulty}`}>
                  {DIFFICULTY_LABEL[scenario.difficulty]}
                </span>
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
                <span className={`activity activity-${activity}`} aria-live="polite">
                  <span className="activity-pulse" />
                  {activityLabel}
                </span>
              </div>

              <div className="video-frame">
                <video
                  ref={videoRef}
                  poster={poster || undefined}
                  autoPlay
                  muted
                  loop
                  playsInline
                  onPlaying={(event) => {
                    // "playing" can fire before a frame is painted: wait for the first one.
                    const video = event.currentTarget as HTMLVideoElement & {
                      requestVideoFrameCallback?: (callback: () => void) => number;
                    };
                    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => setIdleMoving(true));
                    else setIdleMoving(true);
                  }}
                  onWaiting={() => setIdleMoving(false)}
                  onStalled={() => setIdleMoving(false)}
                />
                <video
                  ref={liveVideoRef}
                  className={`live-video ${liveVisible ? "live-video-visible" : ""}`}
                  autoPlay
                  playsInline
                />
                {!avatar && (
                  <div className="video-empty">
                    <span className="avatar-placeholder" aria-hidden="true">
                      <svg viewBox="0 0 48 48" fill="none">
                        <circle cx="24" cy="18" r="8" />
                        <path d="M10 40c1.8-8 6.5-12 14-12s12.2 4 14 12" />
                      </svg>
                    </span>
                    <strong>{avatar ? "Your patient will appear here" : "No avatar for this case yet"}</strong>
                    <span>{avatar ? "Press “Talk to patient” and greet them to begin." : "The interview runs as text chat."}</span>
                  </div>
                )}
                <div className="video-vignette" />
                {avatar && (
                  <div
                    className={`avatar-cover ${avatarLoading || liveFailed ? "avatar-cover-visible" : ""}`}
                    role="status"
                    aria-hidden={!(avatarLoading || liveFailed)}
                  >
                    {liveFailed ? (
                      <>
                        <strong>The patient’s video could not connect</strong>
                        <span>{liveFailed}</span>
                        <div className="avatar-cover-actions">
                          <button type="button" className="button button-primary" onClick={retryLive}>
                            Try again
                          </button>
                          <span>or keep going: the patient answers in the chat.</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <span className="avatar-loader" aria-hidden="true">
                          <span /><span /><span />
                        </span>
                        <strong>
                          {!idleMoving
                            ? `Bringing in ${agentName.split(" ")[0]}…`
                            : wasLiveRef.current
                              ? "Reconnecting…"
                              : "Connecting to the patient…"}
                        </strong>
                        <span>This takes a few seconds. You can start once the patient is ready.</span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="patient-actions">
                <button
                  className={`button talk-button ${listening ? "recording" : ""}`}
                  onClick={() => void (listening ? stopListening() : startListening())}
                  disabled={avatarLoading || activity === "thinking" || activity === "talking"}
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
                {(sessionOpen || hasStudentTurn) && (
                  <button className="button button-quiet" onClick={endSession}>
                    End session
                  </button>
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

              <div
                className="conversation-body"
                aria-live="polite"
                ref={conversationRef}
                onScroll={(event) => {
                  const body = event.currentTarget;
                  followChatRef.current = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
                }}
              >
                {messages.length > 0 ? (
                  <div className="messages">
                    {messages.map((message) => (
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
                    <p>The patient is waiting for you: greet them and ask what brings them in, then follow up on what they tell you.</p>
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
                  placeholder={avatarLoading ? "The patient is getting ready…" : "Type a question…"}
                  onFocus={warmUp}
                />
                <button
                  className="send-button"
                  type="submit"
                  disabled={!text.trim() || avatarLoading}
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
        </>
      )}

      <footer className="footer">
        <span>A.V.E. clinical simulation</span>
        <span>Use Chrome or Edge for the best voice experience</span>
      </footer>
    </main>
  );
}
