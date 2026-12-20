import { useEffect, useRef, useState } from 'react';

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
  const synth = window.speechSynthesis;
  const canSpeak = !!synth && typeof SpeechSynthesisUtterance !== 'undefined';
  const [speed, setSpeed] = useState(1);
  const [recording, setRecording] = useState(false);
  const [transcript, edit] = useState('');
  const [error, warn] = useState('');
  const [locale, select] = useState(language === 'HINDI' ? 'hi-IN' : 'en-IN');
  const mic = useRef<Recognition | null>(null);
  const speaking = useRef<SpeechSynthesisUtterance | null>(null);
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
  function speak() {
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
  }
  function start() {
    if (!Recognizer || mic.current) return;
    warn('');
    try {
      if (speaking.current) {
        speaking.current = null;
        synth.cancel();
      }
      const instance = new Recognizer();
      instance.lang = locale;
      instance.continuous = true;
      instance.interimResults = false;
      instance.onresult = (e) => {
        if (mic.current !== instance) return;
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
        }
      };
      instance.onend = end;
      instance.onerror = () => {
        if (mic.current === instance)
          warn('Recognition stopped. Check microphone permissions or type below.');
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
  const style =
    'rounded-lg border border-border bg-card px-3 py-2 font-medium text-foreground disabled:opacity-50';
  return (
    <section
      aria-label="Voice practice"
      className="space-y-3 rounded-xl border border-primary/25 bg-primary/10 p-4 text-sm text-foreground"
    >
      <strong>Optional voice practice</strong>
      <p>
        Your browser may send speech to its recognition service. JobPilot does not store audio. Only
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
            <label>
              Speed{' '}
              <select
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
                synth.cancel();
              }}
            >
              Stop playback
            </button>
          </>
        )}
        {Recognizer ? (
          <button type="button" className={style} onClick={recording ? stop : start}>
            {recording ? 'Stop microphone' : 'Start microphone'}
          </button>
        ) : (
          <p>Speech recognition is unavailable. Use the text answer below.</p>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {(recording || transcript) && (
        <>
          <p aria-live="polite">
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
            <p>Shorten the transcript to fit the answer limit.</p>
          )}
          <button
            type="button"
            className={style}
            disabled={recording || !transcript.trim() || transcript.trim().length > remaining}
            onClick={() => {
              append(transcript.trim());
              edit('');
            }}
          >
            Add to answer
          </button>
          <button type="button" className={style} disabled={recording} onClick={() => edit('')}>
            Discard transcript
          </button>
        </>
      )}
    </section>
  );
}
