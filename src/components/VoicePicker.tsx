import { useEffect, useId, useRef, useState } from "react";

/** The book's language. Only voices in this language are offered. */
export const BOOK_LANGUAGE = "en";
const VOICE_KEY = "reader.voice";
const CONFIRMED_KEY = "reader.voice.online-confirmed";
const NATURAL_NAME = /natural|neural/i;

export const LOCAL_VOICE_LABEL = "On this device";
export const ONLINE_VOICE_LABEL =
  "Online: text may be sent to the voice provider";

export function voiceLabel(voice: SpeechSynthesisVoice): string {
  return voice.localService ? LOCAL_VOICE_LABEL : ONLINE_VOICE_LABEL;
}

function isLanguage(lang: string, language: string): boolean {
  return lang.toLowerCase().split(/[-_]/)[0] === language;
}

/** English voices, on-device ones first, then Natural/Neural names, then A to Z. */
export function listVoices(
  voices: readonly SpeechSynthesisVoice[],
  language = BOOK_LANGUAGE,
): SpeechSynthesisVoice[] {
  return voices
    .filter((voice) => isLanguage(voice.lang, language))
    .sort(
      (a, b) =>
        Number(b.localService) - Number(a.localService) ||
        Number(NATURAL_NAME.test(b.name)) - Number(NATURAL_NAME.test(a.name)) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * The voice used until the reader chooses one: an on-device English voice,
 * a Natural or Neural one first, then the browser's default. Never online.
 * Returns null when no on-device English voice exists.
 */
export function pickDefaultVoice(
  voices: readonly SpeechSynthesisVoice[],
  language = BOOK_LANGUAGE,
): SpeechSynthesisVoice | null {
  const local = listVoices(voices, language).filter((v) => v.localService);
  return (
    local.find((v) => NATURAL_NAME.test(v.name)) ??
    local.find((v) => v.default) ??
    local[0] ??
    null
  );
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the choice then lasts for this visit only.
  }
}

function readConfirmed(): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(readStored(CONFIRMED_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

/** The voices the browser knows about. Chrome fills them in after `voiceschanged`. */
export function useVoices(): readonly SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<readonly SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const load = () => setVoices(synth.getVoices?.() ?? []);
    load();
    synth.addEventListener?.("voiceschanged", load);
    return () => synth.removeEventListener?.("voiceschanged", load);
  }, []);
  return voices;
}

export interface VoiceChoice {
  /** The voice that will be used, or null when the browser must pick one. */
  readonly voice: SpeechSynthesisVoice | null;
  /** An online voice waiting for the reader to confirm it. */
  readonly pending: SpeechSynthesisVoice | null;
  readonly choose: (voice: SpeechSynthesisVoice) => void;
  readonly confirm: () => void;
  readonly cancel: () => void;
}

/**
 * The reader's voice choice, kept in localStorage. An online voice is used
 * only after the reader has confirmed it once; until then the default stands.
 */
export function useVoiceChoice(
  voices: readonly SpeechSynthesisVoice[],
): VoiceChoice {
  const [saved, setSaved] = useState<string | null>(() =>
    readStored(VOICE_KEY),
  );
  const [confirmed, setConfirmed] = useState<readonly string[]>(readConfirmed);
  const [pending, setPending] = useState<SpeechSynthesisVoice | null>(null);

  const isAllowed = (voice: SpeechSynthesisVoice) =>
    voice.localService || confirmed.includes(voice.voiceURI);

  const commit = (voice: SpeechSynthesisVoice) => {
    setPending(null);
    setSaved(voice.voiceURI);
    writeStored(VOICE_KEY, voice.voiceURI);
  };

  const chosen =
    voices.find((v) => v.voiceURI === saved && isAllowed(v)) ??
    pickDefaultVoice(voices);

  return {
    voice: chosen,
    pending,
    choose: (voice) => {
      if (isAllowed(voice)) commit(voice);
      else setPending(voice);
    },
    confirm: () => {
      if (!pending) return;
      const next = [...confirmed, pending.voiceURI];
      setConfirmed(next);
      writeStored(CONFIRMED_KEY, JSON.stringify(next));
      commit(pending);
    },
    cancel: () => setPending(null),
  };
}

export interface VoicePickerProps {
  readonly voices: readonly SpeechSynthesisVoice[];
  readonly value: SpeechSynthesisVoice | null;
  readonly pending: SpeechSynthesisVoice | null;
  readonly onChoose: (voice: SpeechSynthesisVoice) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function VoicePicker({
  voices,
  value,
  pending,
  onChoose,
  onConfirm,
  onCancel,
}: VoicePickerProps) {
  const selectId = useId();
  const confirmButton = useRef<HTMLButtonElement>(null);
  const options = listVoices(voices);

  useEffect(() => {
    if (pending) confirmButton.current?.focus();
  }, [pending]);

  const currentName = value?.name ?? "browser default";

  return (
    <div className="voice-picker">
      <label className="field-label" htmlFor={selectId}>
        Voice
      </label>
      <select
        id={selectId}
        className="select"
        value={value?.voiceURI ?? ""}
        disabled={options.length === 0}
        onChange={(event) => {
          const next = options.find((v) => v.voiceURI === event.target.value);
          if (next) onChoose(next);
        }}
      >
        {value ? null : (
          <option value="">Browser default: may be online</option>
        )}
        {options.map((voice) => (
          <option key={voice.voiceURI} value={voice.voiceURI}>
            {`${voice.name} (${voice.lang}): ${voiceLabel(voice)}`}
          </option>
        ))}
      </select>
      {pending ? (
        <div className="notice voice-notice">
          <p>
            {pending.name} is online: its text is sent to the voice provider.
          </p>
          <div className="btn-row">
            <button
              ref={confirmButton}
              type="button"
              className="btn btn-primary"
              onClick={onConfirm}
            >
              Use online voice
            </button>
            <button type="button" className="btn btn-quiet" onClick={onCancel}>
              Keep {currentName}
            </button>
          </div>
        </div>
      ) : null}
      <p className="hint">
        {value
          ? `Current voice: ${value.name}. ${voiceLabel(value)}.`
          : "No on-device English voice was found, so the browser picks one, which may be online."}
      </p>
    </div>
  );
}
