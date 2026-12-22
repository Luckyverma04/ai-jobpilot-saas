import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type VoiceWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

const FILLER_REGEX = /\b(um+|uh+|ah+|er+|like|basically|actually|you know|sort of|kind of)\b/gi;

export function analyzeVoiceTranscriptMetrics(transcript: string, elapsedSeconds: number, longPauses: number) {
  const words = transcript.trim() ? transcript.trim().split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const wpm =
    wordCount > 0 && elapsedSeconds >= 3
      ? Math.round((wordCount / Math.max(1, elapsedSeconds)) * 60)
      : null;
  const fillerMatches = transcript.match(FILLER_REGEX) ?? [];
  return {
    wordCount,
    wpm,
    fillerCount: fillerMatches.length,
    longPauses,
    elapsedSeconds,
  };
}

export function VoicePractice({
  question,
  language,
  remaining,
  append,
}: {
  question: string;
  language: string;
  remaining: number;
  append: (s: string) => void;
}) {
  const browser = window as VoiceWindow;
  const Recognizer = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  const canSpeak = !!synth && typeof SpeechSynthesisUtterance !== 'undefined';

  const [speed, setSpeed] = useState(1);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcript, edit] = useState('');
  const [error, warn] = useState('');
  const [locale, select] = useState(language === 'HINDI' ? 'hi-IN' : 'en-IN');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [longPauses, setLongPauses] = useState(0);

  const mic = useRef<Recognition | null>(null);
  const speaking = useRef<SpeechSynthesisUtterance | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const lastChunkAtRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      const current = mic.current;
      mic.current = null;
      if (current) {
        current.onend = current.onerror = current.onresult = null;
        current.abort();
      }
      if (speaking.current) synth?.cancel();
    },
    [synth],
  );

  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      if (startedAtRef.current) {
        setElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const speak = useCallback(() => {
    if (!canSpeak || !synth) return;
    try {
      warn('');
      speaking.current = null;
      synth.cancel();
      const speech = new SpeechSynthesisUtterance(question);
      speech.lang = locale;
      speech.rate = speed;
      speaking.current = speech;
      speech.onend = () => {
        if (speaking.current === speech) speaking.current = null;
      };
      speech.onerror = () => {
        if (speaking.current === speech) warn('Playback unavailable. Read the question above.');
      };
      synth.speak(speech);
    } catch {
      warn('Playback unavailable. Read the question above.');
    }
  }, [canSpeak, locale, question, speed, synth]);

  useEffect(() => {
    if (autoSpeak && canSpeak && question) {
      speak();
    }
  }, [autoSpeak, canSpeak, question, speak]);

  function start() {
    if (!Recognizer || mic.current) return;
    warn('');
    try {
      if (speaking.current) {
        speaking.current = null;
        synth?.cancel();
      }
      const instance = new Recognizer();
      instance.lang = locale;
      instance.continuous = true;
      instance.interimResults = false;
      startedAtRef.current = Date.now();
      lastChunkAtRef.current = Date.now();
      setElapsedSeconds(0);
      setLongPauses(0);

      instance.onresult = (e) => {
        if (mic.current !== instance) return;
        const now = Date.now();
        if (lastChunkAtRef.current && now - lastChunkAtRef.current > 3000) {
          setLongPauses((prev) => prev + 1);
        }
        lastChunkAtRef.current = now;
        let addition = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const result = e.results[i];
          if (result?.isFinal) addition += ' ' + result[0].transcript;
        }
        edit((current) => (current + addition).trim().slice(0, 12000));
      };
      const end = () => {
        if (mic.current === instance) {
          mic.current = null;
          setRecording(false);
          if (startedAtRef.current) {
            setElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)));
          }
        }
      };
      instance.onend = end;
      instance.onerror = () => {
        if (mic.current === instance) {
          warn('Recognition stopped. Check microphone permissions or type below.');
        }
        end();
      };
      mic.current = instance;
      setRecording(true);
      instance.start();
    } catch {
      mic.current = null;
      setRecording(false);
      warn('Microphone unavailable. Type your answer below.');
    }
  }

  function stop() {
    try {
      mic.current?.stop();
    } catch {
      mic.current?.abort();
      mic.current = null;
      setRecording(false);
    }
  }

  const metrics = useMemo(
    () => analyzeVoiceTranscriptMetrics(transcript, elapsedSeconds, longPauses),
    [transcript, elapsedSeconds, longPauses],
  );

  const style =
    'rounded-lg border border-border bg-card px-3 py-2 font-medium text-foreground disabled:opacity-50';
  return (
    <section
      aria-label="Voice practice"
      className="space-y-3 rounded-xl border border-primary/25 bg-primary/10 p-4 text-sm text-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Optional voice practice</strong>
        {canSpeak && (
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={autoSpeak}
              onChange={(e) => setAutoSpeak(e.target.checked)}
              className="rounded accent-primary"
            />
            <span>Auto read-aloud</span>
          </label>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Uses your browser&apos;s built-in Speech API only. JobPilot never uploads or stores audio. Only
        submit text you have reviewed.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {(Recognizer || canSpeak) && (
          <select
            aria-label="Speech language"
            className={style}
            disabled={recording}
            value={locale}
            onChange={(e) => select(e.target.value)}
          >
            <option value="en-IN">English (India)</option>
            <option value="hi-IN">Hindi</option>
            <option value="en-US">English (US)</option>
          </select>
        )}
        {canSpeak && (
          <>
            <label className="text-xs">
              Speed{' '}
              <select
                aria-label="Speech speed"
                className={style}
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
              >
                {[0.75, 1, 1.25, 1.5].map((r) => (
                  <option key={r} value={r}>
                    {r}×
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={style} disabled={recording} onClick={speak}>
              Read or repeat question
            </button>
            <button
              type="button"
              className={style}
              onClick={() => {
                speaking.current = null;
                synth?.cancel();
              }}
            >
              Stop playback
            </button>
          </>
        )}
        {Recognizer ? (
          <button type="button" className={style} onClick={recording ? stop : start}>
            {recording && (
              <span className="fd-mic mr-1.5" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </span>
            )}
            {recording ? 'Stop microphone' : 'Start microphone'}
          </button>
        ) : (
          <p className="text-xs text-muted-foreground" role="status">
            Speech recognition is unavailable in this browser. Type your answer directly below.
          </p>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {(recording || transcript) && (
        <>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground" aria-label="Voice pace metrics">
            <span>Words: <strong className="text-foreground">{metrics.wordCount}</strong></span>
            <span>Pace: <strong className="text-foreground">{metrics.wpm !== null ? `${metrics.wpm} WPM` : '—'}</strong></span>
            <span>Fillers: <strong className="text-foreground">{metrics.fillerCount}</strong></span>
            <span>Pauses (&gt;3s): <strong className="text-foreground">{metrics.longPauses}</strong></span>
          </div>
          <p aria-live="polite" className="text-xs text-muted-foreground">
            {recording
              ? 'Listening… Stop before editing.'
              : 'Edit the transcript before adding it to your answer.'}
          </p>
          <textarea
            className="field"
            aria-label="Speech transcript"
            readOnly={recording}
            value={transcript}
            onChange={(e) => edit(e.target.value)}
          />
          {transcript.trim().length > remaining && (
            <p className="text-xs text-destructive">Shorten the transcript to fit the answer limit.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={style}
              disabled={recording || !transcript.trim() || transcript.trim().length > remaining}
              onClick={() => {
                append(transcript.trim());
                edit('');
                setElapsedSeconds(0);
                setLongPauses(0);
              }}
            >
              Add to answer
            </button>
            <button
              type="button"
              className={style}
              disabled={recording}
              onClick={() => {
                edit('');
                setElapsedSeconds(0);
                setLongPauses(0);
              }}
            >
              Discard transcript
            </button>
          </div>
        </>
      )}
    </section>
  );
}
