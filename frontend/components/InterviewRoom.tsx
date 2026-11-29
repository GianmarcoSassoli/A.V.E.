"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { AgentManager, TtsProvider } from "@d-id/client-sdk";
import { HandsFreeListener, speechServiceMissing } from "@/lib/stt";
import { VoiceGate } from "@/lib/voiceGate";
import { DIFFICULTY_LABEL } from "@/lib/difficulty";
import { PUBLIC_BACKEND_URL } from "@/lib/backend";
import type { Scenario } from "@/lib/scenarios";
import { BrandLink } from "@/components/BrandLink";
import FeedbackReportView from "@/components/FeedbackReport";
import SpokenText, { DEFAULT_MS_PER_CHAR, measuredMsPerChar, speechChars } from "@/components/SpokenText";
import { createVoiceMeter, type VoiceMeter } from "@/lib/voiceMeter";
import { fetchFeedback, type FeedbackState, type FeedbackTurn } from "@/lib/feedback";
import { COACH_STORAGE_KEY, step as coachStep, type CoachNote, type CoachScore, type Moment } from "@/lib/coach";

type ConnectionStatus = "disconnected" | "connecting" | "connected";
type Activity = "idle" | "listening" | "thinking" | "talking";
/** How a patient reply is shown while the avatar says it: hidden until the voice starts,
 * then word by word in step with it. A message without `speech` is shown in full. */
type Speech =
  | { phase: "waiting"; rate: number; msPerChar: number }
  | { phase: "speaking"; rate: number; msPerChar: number; startedAt: number };
/** `interrupted`: the student cut the patient off; `content` holds roughly the part they heard. */
type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  speech?: Speech;
  interrupted?: boolean;
};
/** Per-turn timing from sending the question: the model alone, the reply text back in the
 * browser, and the avatar starting to speak. Shown under the patient's name. */
type TurnLatency = { llmMs: number; replyMs: number; speakingMs?: number };
/** How the latest turn ended: "waiting" for the voice, "done" (voice started, or the text
 * of a text-only case), or "no_voice" (the avatar never said it). */
type TurnOutcome = "waiting" | "done" | "no_voice";
/** `last`: the latest turn; `done`: the reply time of every "done" turn, for the session median. */
type LatencyView = { last: TurnLatency; outcome: TurnOutcome; done: number[] };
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

/** Show a reply in full if the avatar has not started saying it after this long. */
const SPEECH_START_TIMEOUT_MS = 10_000;
/** Relative height of each equalizer bar at full loudness, tallest in the middle. */
const EQUALIZER_SHAPE = [0.45, 0.7, 0.9, 1, 0.9, 0.7, 0.45];

/** The speaking rate of an emotional voice (Microsoft sends it as e.g. "1.08"), or 1. */
function voiceRate(voice?: TtsProvider | null): number {
  const rate = Number.parseFloat(
    (voice as { voiceConfig?: { rate?: string } } | null | undefined)?.voiceConfig?.rate ?? "",
  );
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
}

/** The pause after the student stops talking that ends their turn (lib/stt.ts), not in the reply time. */
const END_OF_TURN_PAUSE_S = 1.1;

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** How long a new answer waits for a cut-off one to finish playing muted in the background. */
const STOP_WAIT_MS = { native: 1_500, fallback: 15_000 };

/** The first `chars` speech characters of `line`, ending in "—"; null when about all of it was said. */
function heardPart(line: string, chars: number): string | null {
  const words = line.trim().split(/\s+/);
  let said = 0;
  let count = 0;
  while (count < words.length && said + speechChars(words[count]) <= chars) {
    said += speechChars(words[count]) + 1;
    count++;
  }
  if (count >= words.length - 1) return null;
  return `${words.slice(0, Math.max(1, count)).join(" ").replace(/[\s,.;:!?…-]+$/, "")}—`;
}

// The time prefix keeps ids unique when hot reload resets the counter mid-conversation.
let messageCounter = 0;
const nextId = () => `m${Date.now().toString(36)}-${++messageCounter}`;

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
  // Hands-free microphone: open after one tap, a pause ends the student's turn, and
  // speaking over the patient interrupts it.
  const listenerRef = useRef<HandsFreeListener | null>(null);
  const gateRef = useRef<VoiceGate | null>(null);
  const micOnRef = useRef(false);
  /** The line the patient is saying, so the microphone can tell its voice from the student's. */
  const speakingLineRef = useRef<string | null>(null);
  /** The question waiting for the patient's reply: more speech before it arrives is merged in. */
  const pendingRef = useRef<{ controller: AbortController; messageId: string; text: string } | null>(null);
  // `silenced`: the student cut in, so the live layer stays muted and hidden until that
  // answer has stopped (D-ID's own interrupt only works on fluent streams; on others the
  // answer plays on, unheard, in the background).
  const silencedRef = useRef(false);
  const stopWaitersRef = useRef<(() => void)[]>([]);
  /** D-ID rejected the emotional voice once: skip it, rather than pay a failed request every turn. */
  const voiceRejectedRef = useRef(false);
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
  const badNews = scenario.kind === "bad_news";
  const [connection, setConnection] = useState<ConnectionStatus>("disconnected");
  const [activity, setActivity] = useState<Activity>("idle");
  const [micOn, setMicOn] = useState(false);
  /** Microphone level for the meter, 0-1, and whether it counts as a close voice. */
  const [micLevel, setMicLevel] = useState({ value: 0, voice: false });
  const [poster, setPoster] = useState("");
  const [liveVisible, setLiveVisible] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latency, setLatency] = useState<LatencyView | null>(null);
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

  // Coach mode (lib/coach.ts): optional hints when the patient's emotion changes, and
  // whether the student's answer helped. Off by default; the choice is remembered.
  const [coachOn, setCoachOn] = useState(false);
  const coachOnRef = useRef(false);
  const [coachNote, setCoachNote] = useState<CoachNote | null>(null);
  const [coachScore, setCoachScore] = useState<CoachScore>({ handled: 0, moments: 0 });
  /** The open moment the student's next answer is judged against, and the reply that opened it. */
  const momentRef = useRef<(Moment & { replyId: string }) | null>(null);
  /** The emotion of the previous patient reply, to spot a change. */
  const lastEmotionRef = useRef<Emotion | null>(null);

  useEffect(() => {
    let saved = false;
    try {
      saved = window.localStorage.getItem(COACH_STORAGE_KEY) === "on";
    } catch {
      // Storage blocked (private window, site data off): hints start off.
    }
    coachOnRef.current = saved;
    setCoachOn(saved);
  }, []);

  const resetCoach = useCallback(() => {
    momentRef.current = null;
    lastEmotionRef.current = null;
    setCoachNote(null);
    setCoachScore({ handled: 0, moments: 0 });
  }, []);

  const toggleCoach = useCallback(() => {
    const next = !coachOnRef.current;
    coachOnRef.current = next;
    setCoachOn(next);
    try {
      window.localStorage.setItem(COACH_STORAGE_KEY, next ? "on" : "off");
    } catch {
      // Not remembered, but the toggle still works for this page.
    }
    momentRef.current = null;
    setCoachNote(null);
  }, []);

  /** A patient reply arrived: judge the open moment, or look for a new one. */
  const coachReply = useCallback((replyId: string, emotion: Emotion | undefined) => {
    const previous = lastEmotionRef.current;
    if (emotion) lastEmotionRef.current = emotion;
    console.info("[coach] emotion", emotion);
    if (!coachOnRef.current || !emotion) return;

    let open = momentRef.current;
    // A moment opened by a reply the student never heard (cut off before it played) is dropped.
    if (open && !messagesRef.current.some((message) => message.id === open?.replyId)) open = null;
    const result = coachStep(open, previous, replyId, emotion);
    momentRef.current = result.moment
      ? { ...result.moment, replyId: result.opened ? replyId : open?.replyId ?? replyId }
      : null;
    if (result.opened || result.handled) {
      setCoachScore((score) => ({
        handled: score.handled + (result.handled ? 1 : 0),
        moments: score.moments + (result.opened ? 1 : 0),
      }));
    }
    // A reply with nothing to say keeps the last note up (e.g. "Well done") until the next question.
    if (result.note) setCoachNote(result.note);
  }, []);

  const sessionOpen = connection !== "disconnected";
  /** What the patient does when it is not thinking or talking: listen while the mic is open. */
  const restingActivity = (): Activity => (micOnRef.current ? "listening" : "idle");
  const hasStudentTurn = messages.some((message) => message.role === "user");

  const pushMessage = useCallback((message: ChatMessage) => {
    messagesRef.current = [...messagesRef.current, message];
    setMessages(messagesRef.current);
  }, []);

  const updateMessage = useCallback((id: string, update: (message: ChatMessage) => ChatMessage) => {
    messagesRef.current = messagesRef.current.map((message) => (message.id === id ? update(message) : message));
    setMessages(messagesRef.current);
  }, []);

  // In voice mode a reply appears with the patient's voice, not before it: it waits
  // hidden until the avatar starts talking, then comes in word by word.
  const pendingSpeechRef = useRef<string | null>(null);
  const speakingRef = useRef<string | null>(null);
  const speechTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The avatar's audio, which the reply text follows while it is spoken. */
  const meterRef = useRef<VoiceMeter | null>(null);
  /** The patient's speaking pace at normal rate, learnt from each reply this session. */
  const paceRef = useRef(DEFAULT_MS_PER_CHAR);

  const clearSpeechTimeout = useCallback(() => {
    if (speechTimeoutRef.current) clearTimeout(speechTimeoutRef.current);
    speechTimeoutRef.current = null;
  }, []);

  /** Show the reply `id` in full. */
  const revealMessage = useCallback((id: string) => {
    updateMessage(id, (message) => {
      if (!message.speech) return message;
      const { speech: _speech, ...shown } = message;
      return shown;
    });
  }, [updateMessage]);

  /** The avatar started talking: the waiting reply starts coming in. */
  const startSpeech = useCallback(() => {
    const id = pendingSpeechRef.current;
    if (!id) return;
    pendingSpeechRef.current = null;
    speakingRef.current = id;
    clearSpeechTimeout();
    meterRef.current?.reset();
    const startedAt = performance.now();
    updateMessage(id, (message) =>
      message.speech ? { ...message, speech: { ...message.speech, phase: "speaking", startedAt } } : message,
    );
  }, [clearSpeechTimeout, updateMessage]);

  /** The avatar stopped talking: whatever is still hidden of its reply appears. */
  const endSpeech = useCallback(() => {
    const id = speakingRef.current;
    if (!id) return;
    speakingRef.current = null;
    // Learn the voice's real pace for the next replies.
    const message = messagesRef.current.find((candidate) => candidate.id === id);
    const meter = meterRef.current;
    if (message?.speech && meter) {
      const chars = speechChars(message.content);
      const voicedMs = meter.voicedMs();
      paceRef.current = measuredMsPerChar(paceRef.current, voicedMs * message.speech.rate, chars);
      console.info("[speech pace]", { chars, voicedMs: Math.round(voicedMs), msPerChar: Math.round(paceRef.current) });
    }
    revealMessage(id);
  }, [revealMessage]);

  /** Show every reply in full now (a failed voice, a new question, a lost connection). */
  const flushSpeech = useCallback(() => {
    clearSpeechTimeout();
    for (const ref of [pendingSpeechRef, speakingRef]) {
      if (ref.current) revealMessage(ref.current);
      ref.current = null;
    }
  }, [clearSpeechTimeout, revealMessage]);

  const stopMic = useCallback(() => {
    listenerRef.current?.stop();
    listenerRef.current = null;
    gateRef.current?.stop();
    gateRef.current = null;
    micOnRef.current = false;
    setMicOn(false);
  }, []);

  const disconnect = useCallback(async () => {
    stopMic();
    pendingRef.current?.controller.abort();
    pendingRef.current = null;
    speakingLineRef.current = null;
    silencedRef.current = false;
    stopWaitersRef.current.splice(0).forEach((resolve) => resolve());
    meterRef.current?.close();
    meterRef.current = null;

    const manager = managerRef.current;
    managerRef.current = null;
    liveRef.current = null;
    if (manager) await manager.disconnect().catch(() => undefined);

    streamRef.current = null;
    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = null;
      liveVideoRef.current.muted = false;
    }
    setLiveVisible(false);
    setConnection("disconnected");
    setActivity("idle");
  }, [stopMic]);

  // Keep the latest message in view. A question the student just asked always scrolls
  // down; a patient reply only does if the student has not scrolled up to read.
  useEffect(() => {
    const body = conversationRef.current;
    if (!body || messages.length === 0) return;
    if (messages[messages.length - 1].role === "user") followChatRef.current = true;
    if (followChatRef.current) body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
  }, [messages]);

  // Level meter while the microphone is open.
  useEffect(() => {
    if (!micOn) {
      setMicLevel({ value: 0, voice: false });
      return;
    }
    const timer = setInterval(() => {
      const gate = gateRef.current;
      if (!gate) {
        setMicLevel((previous) => (previous.value === 0 && !previous.voice ? previous : { value: 0, voice: false }));
        return;
      }
      const value = Math.min(1, Math.max(0, (gate.level + 70) / 50));
      setMicLevel({ value, voice: gate.level > gate.threshold(speakingLineRef.current !== null) });
    }, 80);
    return () => clearInterval(timer);
  }, [micOn]);

  useEffect(() => {
    endedRef.current = false;
    return () => {
      endedRef.current = true;
      if (speechTimeoutRef.current) clearTimeout(speechTimeoutRef.current);
      meterRef.current?.close();
      meterRef.current = null;
      listenerRef.current?.stop();
      listenerRef.current = null;
      gateRef.current?.stop();
      pendingRef.current?.controller.abort();
      void managerRef.current?.disconnect();
      feedbackAbortRef.current?.abort();
    };
  }, []);

  /** Puts a turn's timing on screen. Only "done" turns count towards the median, so a
   * turn whose voice failed does not make the patient look faster than it is. */
  const showLatency = useCallback((timing: TurnLatency, outcome: TurnOutcome) => {
    setLatency((previous) => ({
      last: timing,
      outcome,
      done: outcome === "done" ? [...(previous?.done ?? []), timing.speakingMs ?? timing.replyMs] : (previous?.done ?? []),
    }));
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
    const isExpressive = () => managerRef.current?.agent.avatar.type === "expressive";
    /** An answer's video stopped: a cut-off answer is over, so the patient may be heard again. */
    const speechStopped = () => {
      speakingLineRef.current = null;
      listenerRef.current?.clearEcho();
      if (silencedRef.current) {
        silencedRef.current = false;
        if (liveVideoRef.current) liveVideoRef.current.muted = false;
        if (isExpressive()) showLive();
      }
      stopWaitersRef.current.splice(0).forEach((resolve) => resolve());
    };
    const markSpeaking = () => {
      const started = turnStartRef.current;
      if (started === null) return;
      turnStartRef.current = null;
      const speakingMs = Math.round(performance.now() - started);
      if (latencyRef.current) {
        latencyRef.current = { ...latencyRef.current, speakingMs };
        console.info("[turn timing]", latencyRef.current);
        showLatency(latencyRef.current, "done");
      }
    };
    return did.createAgentManager(avatar.agentId, {
      auth: { type: "key", clientKey: avatar.clientKey },
      callbacks: {
        onSrcObjectReady(stream) {
          streamRef.current = stream;
          attachLive(stream);
          meterRef.current?.close();
          meterRef.current = createVoiceMeter(stream);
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
            // A cut-off answer still playing muted in the background.
            if (silencedRef.current) return;
            showLive();
            markSpeaking();
            startSpeech();
            setActivity("talking");
          } else {
            if (!isExpressive()) showIdle();
            endSpeech();
            speechStopped();
            setActivity(restingActivity());
          }
        },
        onConnectionStateChange(state, reason) {
          if (state === "connected") setConnection("connected");
          if (["closed", "completed", "disconnected", "fail"].includes(state)) {
            liveRef.current = null;
            flushSpeech();
            setConnection("disconnected");
            setActivity(restingActivity());
          }
          if (state === "fail") {
            setLiveFailed(reason || "The D-ID real-time connection failed.");
          }
        },
        onAgentActivityStateChange(state) {
          if (state === "TALKING") {
            if (silencedRef.current) return;
            markSpeaking();
            startSpeech();
            setActivity("talking");
          } else if (state === "LOADING") {
            if (!silencedRef.current) setActivity("thinking");
          } else {
            endSpeech();
            if (state === "IDLE") speechStopped();
            setActivity(restingActivity());
          }
        },
        onError(sdkError) {
          const message = sdkError.message || "The D-ID SDK reported an error.";
          // Before the patient was ever live, the loading cover shows it with a retry.
          if (wasLiveRef.current) setError(message);
          else setLiveFailed(message);
        },
      },
    });
  }, [avatar, endSpeech, flushSpeech, showLatency, startSpeech]);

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
   * connection only if it is not open yet. Without an avatar the reply is text only.
   * Returns whether the avatar was asked to speak. */
  const speak = useCallback(async (line: string, voice?: TtsProvider | null): Promise<boolean> => {
    if (!avatar) {
      setActivity(restingActivity());
      return false;
    }
    setActivity("thinking");
    let manager: AgentManager;
    try {
      manager = await startLive();
    } catch (caught) {
      setActivity(restingActivity());
      setError(`The patient's video could not connect, so the answer is shown as text only. ${
        caught instanceof Error ? caught.message : ""
      }`.trim());
      return false;
    }
    if (endedRef.current) return false;
    if (silencedRef.current) {
      // The student cut the last answer off: let it stop before the patient speaks again.
      const native = manager.isInterruptAvailable?.() ?? false;
      await new Promise<void>((resolve) => {
        stopWaitersRef.current.push(resolve);
        setTimeout(resolve, native ? STOP_WAIT_MS.native : STOP_WAIT_MS.fallback);
      });
      if (endedRef.current) return false;
      silencedRef.current = false;
      if (liveVideoRef.current) liveVideoRef.current.muted = false;
      setActivity("thinking");
    }
    speakingLineRef.current = line;
    listenerRef.current?.setEcho(line);
    if (!voice || voiceRejectedRef.current) {
      await manager.speak({ type: "text", input: line });
      return true;
    }
    try {
      await manager.speak({ type: "text", input: line, provider: voice });
    } catch (caught) {
      // A style or voice D-ID rejects must not silence the patient: say it plainly, and
      // skip the emotional voice from now on instead of a failed request every turn.
      console.warn("D-ID rejected the emotional voice, speaking plainly from now on.", voice, caught);
      voiceRejectedRef.current = true;
      await manager.speak({ type: "text", input: line });
    }
    return true;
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

    // A question asked while the patient is still talking shows the earlier reply in full.
    flushSpeech();
    const history = messagesRef.current.map(({ role, content }) => ({ role, content }));

    // The question is in the conversation now; the live box is only for words being heard.
    setTranscript("");
    const messageId = nextId();
    pushMessage({ id: messageId, role: "user", content: cleanMessage });
    // "Well done" and co. are about the last answer: they go once the student moves on.
    setCoachNote((note) => (note && note.kind !== "cue" ? null : note));
    setActivity("thinking");
    setError(null);
    const started = performance.now();
    const controller = new AbortController();
    pendingRef.current = { controller, messageId, text: cleanMessage };

    try {
      const response = await fetch(`${PUBLIC_BACKEND_URL}/api/v1/respond`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scenario_id: scenario.id,
          message: cleanMessage,
          history,
          interview_session_id: interviewSessionRef.current,
        }),
      });
      const result = (await response.json().catch(() => ({}))) as RespondResult;
      if (endedRef.current || controller.signal.aborted) return;
      if (pendingRef.current?.controller === controller) pendingRef.current = null;
      if (!response.ok || !result.response) {
        throw new Error(result.error?.message ?? `The patient could not respond (${response.status}).`);
      }
      if (result.interview_session_id) interviewSessionRef.current = result.interview_session_id;

      latencyRef.current = {
        llmMs: result.meta?.llm_ms ?? 0,
        replyMs: Math.round(performance.now() - started),
      };
      showLatency(latencyRef.current, avatar ? "waiting" : "done");
      turnStartRef.current = avatar ? started : null;
      const replyId = nextId();
      if (avatar) {
        const rate = voiceRate(result.voice);
        // Voice mode: the reply stays hidden until the avatar starts saying it.
        pendingSpeechRef.current = replyId;
        pushMessage({
          id: replyId,
          role: "assistant",
          content: result.response,
          speech: { phase: "waiting", rate, msPerChar: paceRef.current / rate },
        });
      } else {
        pushMessage({ id: replyId, role: "assistant", content: result.response });
      }
      coachReply(replyId, result.emotion);
      const spoken = await speak(result.response, result.voice);
      if (!spoken) {
        flushSpeech();
        // No voice this turn: the reply is only on screen.
        if (latencyRef.current && turnStartRef.current === started) {
          turnStartRef.current = null;
          showLatency(latencyRef.current, "no_voice");
        }
      }
      else if (pendingSpeechRef.current === replyId) {
        // Never leave a reply hidden if the avatar does not start talking.
        clearSpeechTimeout();
        speechTimeoutRef.current = setTimeout(() => {
          if (pendingSpeechRef.current === replyId) flushSpeech();
          if (latencyRef.current && turnStartRef.current === started) {
            turnStartRef.current = null;
            showLatency(latencyRef.current, "no_voice");
          }
        }, SPEECH_START_TIMEOUT_MS);
      }
    } catch (caught) {
      if (endedRef.current || controller.signal.aborted) return;
      if (pendingRef.current?.controller === controller) pendingRef.current = null;
      flushSpeech();
      turnStartRef.current = null;
      setActivity(restingActivity());
      setError(caught instanceof Error ? caught.message : "The patient could not respond.");
    }
  }, [avatar, clearSpeechTimeout, coachReply, flushSpeech, pushMessage, scenario.id, showLatency, speak]);

  /** The student cuts the patient off: stop (or silence) the answer and keep only the part
   * they heard, ending in "—", so the transcript, the next reply and the feedback match
   * what was actually said. */
  const interruptPatient = useCallback(() => {
    // Only an answer that is playing, or about to, can be cut off. Silencing when nothing
    // plays would leave the next answer waiting for an end that never comes (no voice).
    const unheard = pendingSpeechRef.current;
    const speaking = speakingRef.current;
    if (!unheard && !speaking) return;

    managerRef.current?.interrupt({ type: "click" });
    silencedRef.current = true;
    if (liveVideoRef.current) liveVideoRef.current.muted = true;
    setLiveVisible(false);
    turnStartRef.current = null;
    speakingLineRef.current = null;
    listenerRef.current?.clearEcho();
    clearSpeechTimeout();
    pendingSpeechRef.current = null;
    speakingRef.current = null;
    setActivity(restingActivity());

    // Cut off before the answer started playing: the student heard none of it.
    if (unheard) {
      messagesRef.current = messagesRef.current.filter((message) => message.id !== unheard);
      setMessages(messagesRef.current);
    }
    if (speaking) {
      // How much was said, from the voiced audio and the voice's measured pace.
      const meter = meterRef.current;
      updateMessage(speaking, (message) => {
        const { speech, ...shown } = message;
        if (!speech || !meter) return shown;
        const heard = heardPart(message.content, meter.voicedMs() / speech.msPerChar);
        return heard === null ? shown : { ...shown, content: heard, interrupted: true };
      });
    }
  }, [clearSpeechTimeout, updateMessage]);

  /** A finished turn from the microphone or the text box. If the patient has not answered
   * the previous one yet, the student was only pausing: merge both into one question. */
  const handleUtterance = useCallback((message: string) => {
    const pending = pendingRef.current;
    if (pending) {
      pending.controller.abort();
      pendingRef.current = null;
      messagesRef.current = messagesRef.current.filter((item) => item.id !== pending.messageId);
      setMessages(messagesRef.current);
      void sendToPatient(`${pending.text} ${message}`);
      return;
    }
    void sendToPatient(message);
  }, [sendToPatient]);

  /** One tap opens the microphone for the whole conversation; another closes it. */
  const toggleMic = useCallback(() => {
    if (micOnRef.current) {
      stopMic();
      setTranscript("");
      setActivity((current) => (current === "listening" ? "idle" : current));
      return;
    }
    if (!HandsFreeListener.isSupported()) {
      setError("Speech recognition is not supported here. Use Chrome or Edge, or type a message.");
      return;
    }
    const missing = speechServiceMissing();
    if (missing) {
      setError(missing);
      return;
    }
    setError(null);
    setTranscript("");
    warmUp();
    const dropGate = () => {
      gateRef.current?.stop();
      gateRef.current = null;
    };
    const listener: HandsFreeListener = new HandsFreeListener("en-US", {
      onPartial: setTranscript,
      onUtterance: handleUtterance,
      onBargeIn: interruptPatient,
      onError(message, fatal) {
        setError(message);
        if (fatal) {
          listenerRef.current = null;
          dropGate();
          micOnRef.current = false;
          setMicOn(false);
          setActivity((current) => (current === "listening" ? "idle" : current));
        }
      },
      // The loudness check is extra: without it (no permission, old browser) listening still
      // works. Its microphone opens only once recognition has its own, so the two never race.
      onAudioStart() {
        if (!VoiceGate.isSupported() || gateRef.current || listenerRef.current !== listener) return;
        const gate = new VoiceGate();
        gateRef.current = gate;
        gate
          .start()
          .then(() => {
            if (gateRef.current === gate && listenerRef.current === listener) listener.gate = gate;
            else gate.stop();
          })
          .catch((caught: unknown) => {
            if (gateRef.current === gate) gateRef.current = null;
            console.warn("Voice gate unavailable; listening without the loudness check.", caught);
          });
      },
      onGateDropped: dropGate,
    });
    if (speakingLineRef.current) listener.setEcho(speakingLineRef.current);
    listenerRef.current = listener;
    micOnRef.current = true;
    setMicOn(true);
    setActivity((current) => (current === "idle" ? "listening" : current));
    listener.start();
  }, [handleUtterance, interruptPatient, stopMic, warmUp]);

  const submitText = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const message = text.trim();
      if (!message) return;
      setText("");
      interruptPatient(); // does nothing unless an answer is playing or about to
      handleUtterance(message);
    },
    [handleUtterance, interruptPatient, text],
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
    pendingRef.current?.controller.abort();
    pendingRef.current = null;
    // A reply the avatar never started saying was not part of the conversation.
    if (pendingSpeechRef.current) {
      const unspoken = pendingSpeechRef.current;
      pendingSpeechRef.current = null;
      messagesRef.current = messagesRef.current.filter((message) => message.id !== unspoken);
    }
    flushSpeech();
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
  }, [disconnect, flushSpeech, requestFeedback]);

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
    resetCoach();
    setEnded(null);
    setFeedback({ status: "loading" });
    latencyRef.current = null;
    setLatency(null);
    silencedRef.current = false;
    speakingLineRef.current = null;
    if (liveVideoRef.current) liveVideoRef.current.muted = false;
    setTranscript("");
    setText("");
    setError(null);
    setLiveVisible(false);
    setIdleMoving(false);
    setLiveFailed(null);
    wasLiveRef.current = false;
    setRound((current) => current + 1);
  }, [resetCoach]);

  // A coach note appears with its reply: in voice mode once the patient starts saying it.
  const coachVisible = coachOn && Boolean(coachNote) && messages.some(
    (message) => message.id === coachNote?.replyId && message.speech?.phase !== "waiting",
  );

  const activityLabel = {
    idle: "Waiting for you",
    listening: transcript ? "Hearing you" : "Listening",
    thinking: "Preparing response",
    talking: micOn ? "Patient speaking · talk to interrupt" : "Patient speaking",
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
              <p className="eyebrow">{badNews ? "Breaking bad news" : "Patient interview"}</p>
              <h1>{scenario.patientName}</h1>
              <div className="intro-meta">
                <span className={`difficulty difficulty-${scenario.difficulty}`}>
                  {DIFFICULTY_LABEL[scenario.difficulty]}
                </span>
                <span>{scenario.ageLabel} · <span className="capitalize">{scenario.sex}</span></span>
              </div>
            </div>
            <p className="intro-copy">
              <strong>Your task.</strong> {scenario.task}{" "}
              {badNews
                ? "Find out what the patient already knows, prepare them, give the news in plain words, then give them time."
                : "Ask clear questions, listen closely, and follow the details that matter."}
            </p>
          </section>

          <div className="workspace">
            <section className="patient-card" aria-label="Virtual patient">
              <div className="patient-card-header">
                <div>
                  <span className="section-kicker">Virtual patient</span>
                  <h2>{agentName}</h2>
                </div>
                <div className="patient-card-status">
                  <button
                    type="button"
                    className={`coach-toggle ${coachOn ? "coach-toggle-on" : ""}`}
                    onClick={toggleCoach}
                    aria-pressed={coachOn}
                    title={coachOn ? "Hints are on: turn them off to practise without help" : "Show hints when the patient's emotions change"}
                  >
                    <span className="coach-switch" aria-hidden="true" />
                    Hints
                    {coachOn && coachScore.moments > 0 && (
                      <span className="coach-score" title="Emotional moments handled well">
                        {coachScore.handled}/{coachScore.moments}
                      </span>
                    )}
                  </button>
                  <span className={`activity activity-${activity}`} aria-live="polite">
                    <span className="activity-pulse" />
                    {activityLabel}
                  </span>
                </div>
              </div>
              <TurnTiming latency={latency} voice={Boolean(avatar)} />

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
                    <span>{avatar ? "Press “Start talking” and greet them to begin." : "The interview runs as text chat."}</span>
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

              {coachOn && (
                <div className="coach-panel" role="status" aria-live="polite">
                  {coachVisible && coachNote ? (
                    <div key={`${coachNote.replyId}-${coachNote.kind}`} className={`coach-note coach-note-${coachNote.kind}`}>
                      <span className="coach-note-icon" aria-hidden="true">
                        {{ cue: "!", better: "✓", worse: "↑", same: "…" }[coachNote.kind]}
                      </span>
                      <div>
                        <strong>{coachNote.title}</strong>
                        <p>{coachNote.detail}</p>
                      </div>
                      <button
                        type="button"
                        className="coach-note-close"
                        onClick={() => setCoachNote(null)}
                        aria-label="Hide hint"
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <p className="coach-idle">Hints are on: a tip appears here when the patient’s feelings change.</p>
                  )}
                </div>
              )}

              <div className="patient-actions">
                {micOn ? (
                  <div className="mic-controls">
                    <div
                      className={`mic-equalizer ${micLevel.voice ? "voice" : ""}`}
                      role="status"
                      title={micLevel.voice ? "Hearing your voice" : "Too quiet or too far: speak closer to the microphone"}
                    >
                      <span className="mic-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" /></svg>
                      </span>
                      <span className="mic-bars" aria-hidden="true">
                        {EQUALIZER_SHAPE.map((weight, index) => (
                          <span key={index} style={{ height: `${Math.round(12 + 88 * micLevel.value * weight)}%` }} />
                        ))}
                      </span>
                      <small>{micLevel.voice ? "Hearing you" : "Listening…"}</small>
                    </div>
                    <button className="button mic-off-button" onClick={toggleMic} title="Turn the microphone off">
                      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6M4 4l16 16" /></svg>
                      Mic off
                    </button>
                  </div>
                ) : (
                  <button className="button talk-button" onClick={toggleMic} disabled={avatarLoading}>
                    <span className="mic-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" /></svg>
                    </span>
                    <span>
                      <strong>{hasStudentTurn ? "Turn microphone on" : "Start talking"}</strong>
                      <small>Tap once, then talk freely</small>
                    </span>
                  </button>
                )}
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
                    {messages.map((message) => message.speech?.phase === "waiting" ? null : (
                      <article className={`message message-${message.role ?? "assistant"}`} key={message.id}>
                        <div className="message-author">
                          <span className="message-avatar">
                            {message.role === "user" ? "Y" : agentName.charAt(0).toUpperCase()}
                          </span>
                          <strong>{message.role === "user" ? "You" : agentName}</strong>
                        </div>
                        {message.speech?.phase === "speaking" ? (
                          <SpokenText
                            text={message.content}
                            startedAt={message.speech.startedAt}
                            msPerChar={message.speech.msPerChar}
                            meter={meterRef.current}
                          />
                        ) : (
                          <p>{message.content}</p>
                        )}
                        {message.interrupted && <span className="message-interrupted">Cut off by you</span>}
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
                    <p>
                      {badNews
                        ? "The patient is waiting for their results: introduce yourself and find out what they already know before you give the news."
                        : "The patient is waiting for you: greet them and ask what brings them in, then follow up on what they tell you."}
                    </p>
                  </div>
                )}
              </div>

              {transcript && (
                <div className="live-transcript">
                  <span className="transcript-label">
                    <span className="live-dot" />
                    Hearing you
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

/** The reply time of the last turn and the session median, always visible during the
 * interview (CLAUDE.md: measure every turn end to end and keep it visible). */
function TurnTiming({ latency, voice }: { latency: LatencyView | null; voice: boolean }) {
  if (!latency) {
    return <p className="turn-latency">Reply time is measured from your first question.</p>;
  }
  const { last, outcome, done } = latency;
  const parts = [
    `model ${seconds(last.llmMs)}`,
    `reply text ${seconds(last.replyMs)}`,
    ...(last.speakingMs !== undefined ? [`voice started ${seconds(last.speakingMs)}`] : []),
  ];
  const title =
    `From sending your question to the patient ${voice ? "starting to speak" : "answering"}. Last turn: ${parts.join(", ")}. ` +
    `When you talk, the ${END_OF_TURN_PAUSE_S} s pause that ends your turn comes before this.`;
  return (
    <p className="turn-latency" title={title}>
      <strong>
        {outcome === "waiting"
          ? `Reply text ${seconds(last.replyMs)}, voice starting…`
          : outcome === "no_voice"
            ? `Reply text ${seconds(last.replyMs)} · the voice did not start`
            : `Reply ${seconds(last.speakingMs ?? last.replyMs)}`}
      </strong>
      {done.length > 1 && <> · median {seconds(median(done))} over {done.length} turns</>}
      <span className="sr-only"> ({parts.join(", ")})</span>
    </p>
  );
}
