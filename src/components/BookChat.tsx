import { EventType } from "@ag-ui/core";
import type { BaseEvent } from "@ag-ui/core";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { MAX_MESSAGE_LENGTH } from "../agui/agent";
import type { AgentInput } from "../agui/agent";
import {
  CONSENT_TOOL,
  type CloudConsentRequest,
  sectionLengthBars,
} from "../agui/tools";
import type { SummarySource } from "../ai/hybrid";
import type { Book } from "../book/book";
import { wordingFor } from "../book/wording";
import { CLOUD_TRAINING_WARNING, SourceBadge } from "./AiPanel";
import { Chart } from "./Chart";

/** What the chat needs from the agent: src/agui/agent.ts satisfies it. */
export interface ChatAgent {
  run(input: AgentInput): AsyncIterable<BaseEvent>;
}

/** About the sample novel: shown only while the sample book is open. */
export const EXAMPLE_PROMPTS = [
  "Go to where Alice shrinks",
  "Chart how long each section of this chapter is",
  "Summarise this section",
] as const;

/** Fit any document, so they are the only suggestions on a file the reader opened. */
export const GENERIC_PROMPTS = [
  "Summarise this section",
  "Show how long each section is",
] as const;

const STEP_LABELS: Record<string, string> = {
  choose_tool: "Choosing what to do",
  act: "Doing it",
};

interface Step {
  readonly name: string;
  readonly done: boolean;
}

type Consent = "pending" | "sent" | "declined";

type Item =
  | { kind: "user"; id: string; text: string }
  | {
      kind: "assistant";
      id: string;
      text: string;
      source?: SummarySource;
    }
  | { kind: "error"; id: string; text: string }
  | {
      kind: "jump";
      id: string;
      note: string;
      from: { chapter: number; section: number };
      undone: boolean;
    }
  | {
      kind: "chart";
      id: string;
      title: string;
      labels: string[];
      values: number[];
    }
  | {
      kind: "consent";
      id: string;
      request: CloudConsentRequest;
      state: Consent;
    };

export interface BookChatProps {
  readonly agent: ChatAgent;
  readonly book: Book;
  /** True while the sample book is open: it gets its own wording and prompts. Defaults to true. */
  readonly sample?: boolean;
  /** Where the reader is now, 0-based. */
  readonly chapterIndex: number;
  readonly sectionIndex: number;
  /** Move the reader. Both numbers are 0-based. */
  readonly onNavigate: (chapterIndex: number, sectionIndex: number) => void;
  readonly announce?: (message: string) => void;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function BookChat({
  agent,
  book,
  sample = true,
  chapterIndex,
  sectionIndex,
  onNavigate,
  announce,
}: BookChatProps) {
  const words = wordingFor(sample);
  const prompts = sample ? EXAMPLE_PROMPTS : GENERIC_PROMPTS;
  const [items, setItems] = useState<readonly Item[]>([]);
  const [steps, setSteps] = useState<readonly Step[]>([]);
  const [draft, setDraft] = useState("");
  const [running, setRunning] = useState(false);
  const inputId = useId();
  const log = useRef<HTMLDivElement>(null);
  const counter = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const consents = useRef(new Map<string, (allowed: boolean) => void>());
  // The agent and the reader's position are read when a run starts or a
  // tool call ends, so keep the latest in refs instead of re-running effects.
  const latest = useRef({ book, chapterIndex, sectionIndex, onNavigate });
  latest.current = { book, chapterIndex, sectionIndex, onNavigate };

  const nextId = () => `chat-${++counter.current}`;

  const add = useCallback(
    (item: Item) => setItems((all) => [...all, item]),
    [],
  );
  const update = useCallback(
    (id: string, change: (item: Item) => Item) =>
      setItems((all) => all.map((it) => (it.id === id ? change(it) : it))),
    [],
  );

  // Keep the newest message in view without animating.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on new content
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, steps]);

  // Leaving the page or book stops the run and answers any open consent card "no".
  useEffect(() => {
    const open = consents.current;
    return () => {
      controller.current?.abort();
      for (const answer of open.values()) answer(false);
      open.clear();
    };
  }, []);

  function finishTool(id: string, name: string, rawArgs: string) {
    let args: unknown;
    try {
      args = JSON.parse(rawArgs || "{}");
    } catch {
      return;
    }
    const current = latest.current;
    if (name === "navigate_to") {
      const chapter = Number(field(args, "chapter")) - 1;
      const section = Number(field(args, "section")) - 1;
      const target = current.book.chapters[chapter]?.sections[section];
      if (!target) return;
      const title = current.book.chapters[chapter].title;
      const note = `Jumped to ${title}, section ${section + 1}`;
      add({
        kind: "jump",
        id,
        note,
        from: { chapter: current.chapterIndex, section: current.sectionIndex },
        undone: false,
      });
      current.onNavigate(chapter, section);
      announce?.(`${note}.`);
    } else if (name === "show_chart") {
      // Bars are counted here from the book; any numbers in the call are ignored.
      const refs = field(args, "sections");
      if (!Array.isArray(refs)) return;
      const bars = sectionLengthBars(
        current.book,
        refs.map((ref) => ({
          chapter: Number(field(ref, "chapter")),
          section: Number(field(ref, "section")),
        })),
      );
      if (!bars) return;
      add({
        kind: "chart",
        id,
        title: asText(field(args, "title")),
        labels: bars.labels,
        values: bars.values,
      });
    } else if (name === CONSENT_TOOL) {
      add({
        kind: "consent",
        id,
        request: {
          reason: asText(field(args, "reason")),
          characters: Number(field(args, "characters")) || 0,
        },
        state: "pending",
      });
    }
  }

  async function run(text: string) {
    const message = text.trim();
    if (!message || running) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    setSteps([]);
    setDraft("");
    add({ kind: "user", id: nextId(), text: message });
    const tools = new Map<string, { name: string; args: string }>();
    let lastAssistant: string | undefined;
    const current = latest.current;
    try {
      const stream = agent.run({
        threadId: "book-chat",
        runId: nextId(),
        message,
        book: current.book,
        chapterIndex: current.chapterIndex,
        sectionIndex: current.sectionIndex,
        signal: abort.signal,
        awaitConsent: (toolCallId) =>
          new Promise<boolean>((resolve) => {
            consents.current.set(toolCallId, resolve);
          }),
      });
      for await (const event of stream) {
        // Stop was pressed: the agent's abort RUN_ERROR is not worth an alert.
        if (abort.signal.aborted) break;
        const e = event as unknown as Record<string, unknown>;
        const id = asText(e.messageId);
        switch (event.type) {
          case EventType.STEP_STARTED:
            setSteps((all) => [
              ...all,
              { name: asText(e.stepName), done: false },
            ]);
            break;
          case EventType.STEP_FINISHED:
            setSteps((all) =>
              all.map((s) =>
                s.name === asText(e.stepName) ? { ...s, done: true } : s,
              ),
            );
            break;
          case EventType.TEXT_MESSAGE_START:
            lastAssistant = id;
            add({ kind: "assistant", id, text: "" });
            break;
          case EventType.TEXT_MESSAGE_CONTENT:
            update(id, (it) =>
              it.kind === "assistant"
                ? { ...it, text: it.text + asText(e.delta) }
                : it,
            );
            break;
          case EventType.CUSTOM:
            if (
              e.name === "source" &&
              lastAssistant &&
              (e.value === "on-device" || e.value === "cloud")
            ) {
              const source = e.value;
              update(lastAssistant, (it) =>
                it.kind === "assistant" ? { ...it, source } : it,
              );
            }
            break;
          case EventType.TOOL_CALL_START:
            tools.set(asText(e.toolCallId), {
              name: asText(e.toolCallName),
              args: "",
            });
            break;
          case EventType.TOOL_CALL_ARGS: {
            const call = tools.get(asText(e.toolCallId));
            if (call) call.args += asText(e.delta);
            break;
          }
          case EventType.TOOL_CALL_END: {
            const toolId = asText(e.toolCallId);
            const call = tools.get(toolId);
            if (call) finishTool(toolId, call.name, call.args);
            break;
          }
          case EventType.RUN_ERROR:
            add({ kind: "error", id: nextId(), text: asText(e.message) });
            break;
          default:
            break;
        }
      }
    } catch (caught) {
      if (!abort.signal.aborted) {
        add({
          kind: "error",
          id: nextId(),
          text:
            caught instanceof Error && caught.message
              ? caught.message
              : "The chat stopped unexpectedly.",
        });
      }
    } finally {
      consents.current.clear();
      if (controller.current === abort) controller.current = null;
      setRunning(false);
    }
  }

  function answerConsent(id: string, allowed: boolean) {
    update(id, (it) =>
      it.kind === "consent"
        ? { ...it, state: allowed ? "sent" : "declined" }
        : it,
    );
    consents.current.get(id)?.(allowed);
    consents.current.delete(id);
  }

  function stop() {
    controller.current?.abort();
    for (const id of [...consents.current.keys()]) answerConsent(id, false);
  }

  function undo(id: string, from: { chapter: number; section: number }) {
    latest.current.onNavigate(from.chapter, from.section);
    update(id, (it) => (it.kind === "jump" ? { ...it, undone: true } : it));
    announce?.("Went back to where you were.");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(draft);
  }

  return (
    <section className="book-chat" aria-labelledby={`${inputId}-heading`}>
      <h2 id={`${inputId}-heading`} className="panel-heading">
        Chat with your {words.doc}
      </h2>
      <fieldset className="chat-chips" aria-label="Example requests">
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="btn btn-quiet chat-chip"
            aria-label={`Ask the chat: ${prompt}`}
            disabled={running}
            onClick={() => void run(prompt)}
          >
            {prompt}
          </button>
        ))}
      </fieldset>

      <div
        ref={log}
        className="chat-log"
        role="log"
        aria-label="Conversation"
        aria-busy={running}
      >
        {items.length === 0 ? (
          <p className="hint">
            Ask for a {sample ? "chapter" : "section"}, a chart, or a summary.
            On-device first; nothing goes to the cloud until you press Send.
          </p>
        ) : null}
        {items.map((item) => {
          switch (item.kind) {
            case "user":
              return (
                <p key={item.id} className="chat-msg chat-user">
                  <span className="visually-hidden">You: </span>
                  {item.text}
                </p>
              );
            case "assistant":
              return (
                <div
                  key={item.id}
                  className="chat-msg chat-assistant"
                  data-testid="assistant-message"
                >
                  <span className="visually-hidden">Assistant: </span>
                  <p className="chat-text">{item.text}</p>
                  {item.source ? <SourceBadge source={item.source} /> : null}
                </div>
              );
            case "error":
              return (
                <p key={item.id} className="chat-msg chat-error" role="alert">
                  {item.text}
                </p>
              );
            case "jump":
              return (
                <p key={item.id} className="chat-note" data-testid="jump-note">
                  {item.undone ? "Went back. " : `${item.note}. `}
                  {item.undone ? null : (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => undo(item.id, item.from)}
                    >
                      Undo
                    </button>
                  )}
                </p>
              );
            case "chart":
              return (
                <Chart
                  key={item.id}
                  title={item.title}
                  labels={item.labels}
                  values={item.values}
                />
              );
            case "consent":
              return (
                <fieldset
                  key={item.id}
                  className="notice plain"
                  aria-label="Send to Google?"
                  data-testid="consent-card"
                >
                  <p>
                    <strong>Send to Google?</strong> {item.request.reason}{" "}
                    {item.request.characters.toLocaleString("en-US")} characters
                    would be sent. {CLOUD_TRAINING_WARNING}
                  </p>
                  {item.state === "pending" ? (
                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => answerConsent(item.id, true)}
                      >
                        Send
                      </button>
                      <button
                        type="button"
                        className="btn btn-quiet"
                        onClick={() => answerConsent(item.id, false)}
                      >
                        Don't send
                      </button>
                    </div>
                  ) : (
                    <p className="hint">
                      {item.state === "sent"
                        ? "Sent to Google."
                        : "Not sent. Nothing left this device."}
                    </p>
                  )}
                </fieldset>
              );
          }
        })}
      </div>

      <ol className="chat-steps" aria-label="Steps">
        {steps.map((step) => (
          <li key={step.name} data-done={step.done}>
            {STEP_LABELS[step.name] ?? step.name}
            {step.done ? " ✓" : "…"}
          </li>
        ))}
      </ol>

      <form className="chat-form" onSubmit={submit}>
        <label className="field-label" htmlFor={inputId}>
          Message
        </label>
        <div className="btn-row">
          <input
            id={inputId}
            className="text-input"
            type="text"
            value={draft}
            maxLength={MAX_MESSAGE_LENGTH}
            placeholder={prompts[0]}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={running || !draft.trim()}
          >
            Send message
          </button>
          {running ? (
            <button type="button" className="btn btn-quiet" onClick={stop}>
              Stop
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
