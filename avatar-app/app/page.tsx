"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AgentManager, Message } from "@d-id/client-sdk";
import { getSttEngine, type SttEngine } from "@/lib/stt";

type ConnectionStatus =
  | "not configured"
  | "disconnected"
  | "connecting"
  | "connected";
type Activity = "idle" | "listening" | "thinking" | "talking";

const AGENT_ID = process.env.NEXT_PUBLIC_DID_AGENT_ID ?? "";
const CLIENT_KEY = process.env.NEXT_PUBLIC_DID_CLIENT_KEY ?? "";

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const managerRef = useRef<AgentManager | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const microphoneRef = useRef<MediaStream | null>(null);

  const [connection, setConnection] = useState<ConnectionStatus>(
    AGENT_ID && CLIENT_KEY ? "disconnected" : "not configured",
  );
  const [activity, setActivity] = useState<Activity>("idle");
  const [agentName, setAgentName] = useState("D-ID Agent");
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

    if (videoRef.current) videoRef.current.srcObject = null;
    setConnection(configured ? "disconnected" : "not configured");
    setActivity("idle");
  }, [configured, releaseMicrophone]);

  useEffect(() => {
    return () => {
      releaseMicrophone();
      void managerRef.current?.disconnect();
    };
  }, [releaseMicrophone]);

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
      const did = await import("@d-id/client-sdk");
      const manager = await did.createAgentManager(AGENT_ID, {
        auth: { type: "key", clientKey: CLIENT_KEY },
        callbacks: {
          onSrcObjectReady(stream) {
            const video = videoRef.current;
            if (!video) return;
            video.srcObject = stream;
            void video.play().catch(() => undefined);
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

      managerRef.current = manager;
      setAgentName(manager.agent.name || "D-ID Agent");
      setPoster(manager.agent.thumbnail || "");
      await manager.connect();
      setConnection("connected");
    } catch (caught) {
      managerRef.current = null;
      setConnection("disconnected");
      setError(caught instanceof Error ? caught.message : "Could not connect to D-ID.");
    }
  }, [configured]);

  const sendToAgent = useCallback(async (message: string) => {
    const cleanMessage = message.trim();
    const manager = managerRef.current;
    if (!manager || !cleanMessage) return;

    setTranscript(cleanMessage);
    setActivity("thinking");
    setError(null);
    try {
      // chat() sends the user's text through the agent's configured LLM. The
      // answer arrives as a real-time audio/video stream, not a rendered MP4.
      await manager.chat(cleanMessage);
    } catch (caught) {
      setActivity("idle");
      setError(caught instanceof Error ? caught.message : "The agent could not respond.");
    }
  }, []);

  const startListening = useCallback(async () => {
    const manager = managerRef.current;
    if (!manager) return;

    setError(null);
    setTranscript("");

    // Expressive V4 agents accept microphone audio directly through the SDK.
    if (manager.agent.avatar.type === "expressive") {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        microphoneRef.current = stream;
        await manager.publishMicrophoneStream(stream);
        setActivity("listening");
      } catch (caught) {
        releaseMicrophone();
        setError(caught instanceof Error ? caught.message : "Could not open the microphone.");
      }
      return;
    }

    // Talks/Clips agents cannot receive a microphone stream. Transcribe in the
    // browser, then send the final text to the same real-time agent session.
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

  return (
    <main className="page">
      <header className="heading">
        <div>
          <h1>{agentName}</h1>
          <p className="subtitle">Real-time D-ID assistant</p>
        </div>
        <span className={`connection connection-${connection.replace(" ", "-")}`}>
          {connection}
        </span>
      </header>

      <div className="video-frame">
        <video ref={videoRef} poster={poster || undefined} autoPlay playsInline />
        {!poster && !connected && (
          <span className="placeholder">Connect to load your D-ID agent</span>
        )}
        {connected && <span className={`activity activity-${activity}`}>{activity}</span>}
      </div>

      <div className="controls">
        {!connected ? (
          <button onClick={() => void connect()} disabled={!configured || connection === "connecting"}>
            {connection === "connecting" ? "Connecting…" : "Connect avatar"}
          </button>
        ) : (
          <>
            <button
              className={listening ? "recording" : ""}
              onClick={() => void (listening ? stopListening() : startListening())}
              disabled={activity === "thinking" || activity === "talking"}
            >
              {listening ? "⏹ Stop listening" : "🎙 Talk to agent"}
            </button>
            <button className="secondary" onClick={() => void disconnect()}>
              Disconnect
            </button>
          </>
        )}
      </div>

      <form className="composer" onSubmit={submitText}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Or type a message…"
          disabled={!connected}
          aria-label="Message to agent"
        />
        <button type="submit" disabled={!connected || !text.trim()}>
          Send
        </button>
      </form>

      <section className="transcript">
        <div className="label">You said</div>
        {transcript || <span className="placeholder">Your words will appear here…</span>}
      </section>

      {messages.length > 0 && (
        <section className="messages" aria-live="polite">
          {messages.slice(-6).map((message) => (
            <div className={`message message-${message.role ?? "assistant"}`} key={message.id}>
              <strong>{message.role === "user" ? "You" : agentName}</strong>
              <p>{message.content}</p>
            </div>
          ))}
        </section>
      )}

      {!configured && (
        <div className="error">
          Add your D-ID agent ID and browser client key to <code>.env.local</code>, then restart
          <code> npm run dev</code>.
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </main>
  );
}
