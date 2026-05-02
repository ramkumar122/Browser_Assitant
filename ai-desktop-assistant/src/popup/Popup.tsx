/**
 * Popup.tsx — Main UI for the AI Desktop Assistant Chrome extension.
 *
 * Handles voice capture (Web Speech API), chat message display, settings,
 * and communication with the background service worker via chrome.runtime messages.
 * The popup is a single-page React app rendered inside popup.html.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Message, Step, Settings, AIProvider } from '../shared/types';
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../shared/types';

// Generates a short random ID like "k3x9m2p" for messages and steps
const uid = () => Math.random().toString(36).slice(2, 9);

// ── Speech Recognition shim ───────────────────────────────────────────────────
// TypeScript's lib.dom.d.ts doesn't include webkitSpeechRecognition (the only
// implementation in Chrome), so we define a minimal interface ourselves and
// look it up via the webkit-prefixed name at runtime.
interface SRLike {
  continuous: boolean; interimResults: boolean; lang: string;
  onstart: (() => void) | null;
  onresult: ((e: { resultIndex: number; results: { isFinal: boolean; [i: number]: { transcript: string } }[] }) => void) | null;
  onspeechend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
type SRCtor = new () => SRLike;
// Public interface returned to callers — hides all internal implementation details
interface VoiceControls { start(): void; stop(): void; supported: boolean; }

/**
 * createVoiceCapture — factory (not a hook) that wires up the Web Speech API.
 *
 * Returns a plain { start, stop, supported } object stored in a ref so it can
 * be recreated whenever silenceMs or sendMessage changes without violating
 * React's rules-of-hooks.
 */
function createVoiceCapture(opts: {
  onTranscript(t: string): void;
  onLive(t: string): void;
  onError(e: string): void;
  onState(listening: boolean): void;
  silenceMs: number;
}): VoiceControls {
  const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  // Prefer the standard name, fall back to the webkit-prefixed version (Chrome)
  const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!SR) return { start() {}, stop() {}, supported: false };

  let rec: SRLike | null = null;
  let finalText = '';
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };

  // arm() starts (or restarts) the silence timer. After silenceMs of silence,
  // the accumulated finalText is treated as a complete utterance and submitted.
  // Every new word resets the timer so it only fires after a full pause.
  const arm = () => {
    clearTimer();
    timer = setTimeout(() => {
      const t = finalText.trim();
      finalText = '';
      stop();
      if (t) opts.onTranscript(t);
    }, opts.silenceMs);
  };

  function start() {
    if (rec) return;
    finalText = '';
    rec = new SR!();
    // continuous keeps the session alive across natural pauses instead of
    // stopping after the first detected utterance.
    rec.continuous = true;
    // interimResults delivers in-progress transcripts so we can show live
    // text while the user is still speaking.
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onstart = () => opts.onState(true);
    rec.onresult = (e) => {
      clearTimer();
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        // isFinal = true means the engine has committed to this word and won't
        // revise it; false means it's still a live guess (interim).
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      opts.onLive(finalText + interim);
      arm();
    };
    rec.onspeechend = () => arm();
    rec.onerror = (e) => {
      stop();
      // 'no-speech' fires when the mic times out with silence — that's normal
      // (e.g. mic auto-started but user hasn't spoken yet), so we ignore it.
      if (e.error !== 'no-speech') {
        opts.onError(e.error === 'not-allowed'
          ? 'Microphone blocked. Please allow microphone access.'
          : `Voice error: ${e.error}`);
      }
    };
    rec.onend = () => {
      opts.onState(false);
      // If the silence timer didn't fire before recognition ended, submit now
      const t = finalText.trim();
      if (t) { finalText = ''; opts.onTranscript(t); }
      rec = null;
    };
    rec.start();
  }

  function stop() {
    clearTimer();
    rec?.stop();
    rec = null;
    opts.onState(false);
    opts.onLive('');
  }

  return { start, stop, supported: true };
}

// ── SVG Mic Icon — clean outline mic matching the interface style ─────────────
function MicIcon({ size = 24, color = 'currentColor', strokeWidth = 2 }: {
  size?: number; color?: string; strokeWidth?: number;
}) {
  return (
    <svg
      width={size} height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Mic capsule body */}
      <rect x="9" y="2" width="6" height="11" rx="3" ry="3"/>
      {/* Stand arc */}
      <path d="M5 10a7 7 0 0 0 14 0"/>
      {/* Stem */}
      <line x1="12" y1="17" x2="12" y2="21"/>
      {/* Base */}
      <line x1="8" y1="21" x2="16" y2="21"/>
    </svg>
  );
}
function WaveformBars({ active, color = '#6366f1' }: { active: boolean; color?: string }) {
  return (
    <div className="flex items-center justify-center gap-[3px]" style={{ height: 32 }}>
      {Array.from({ length: 10 }).map((_, i) => (
        <div key={i} style={{
          width: 3, borderRadius: 2, backgroundColor: color,
          minHeight: 3, maxHeight: 28,
          animation: active ? `wave ${0.8 + (i % 4) * 0.15}s ease-in-out infinite alternate` : 'none',
          animationDelay: `${i * 0.06}s`,
          height: active ? undefined : 3,
        }} />
      ))}
    </div>
  );
}

// ── Ripple rings (keyframes defined in globals.css as `ripple`) ───────────────
// pointer-events-none lets clicks pass through the rings to the mic button
// underneath — without it the invisible ring divs would swallow click events.
function RippleRings({ color = '#6366f1' }: { color?: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
      {[1, 2, 3].map(i => (
        <div key={i} className="absolute rounded-full border" style={{
          borderColor: color, opacity: 0,
          width: `${56 + i * 24}px`, height: `${56 + i * 24}px`,
          animation: `ripple 2.4s ease-out infinite`,
          animationDelay: `${i * 0.6}s`,
        }} />
      ))}
    </div>
  );
}

// ── Step row ──────────────────────────────────────────────────────────────────
// Renders a single agentic step with its status icon, label, and optional screenshot.
function StepRow({ step }: { step: Step }) {
  const [showShot, setShowShot] = useState(false);
  const icons = { running: '⟳', done: '✓', failed: '✗', pending: '○' };
  const colors = { running: 'text-indigo-400', done: 'text-emerald-400', failed: 'text-red-400', pending: 'text-gray-500' };
  return (
    <div className="flex items-start gap-1.5 py-1 border-t border-gray-700/40 first:border-0">
      {/* animate-spin requires inline-block — the default display:inline on
          <span> doesn't establish a transform context so the spin is a no-op. */}
      <span className={`${colors[step.status]} text-xs mt-0.5 flex-shrink-0 ${step.status === 'running' ? 'animate-spin inline-block' : ''}`}>{icons[step.status]}</span>
      <div className="flex-1 min-w-0">
        <p className={`text-xs ${colors[step.status]} truncate`}>{step.label}</p>
        {step.detail && <p className="text-xs text-gray-500 truncate">{step.detail}</p>}
        {step.screenshot && (
          <button onClick={() => setShowShot(s => !s)} className="text-xs text-indigo-400 hover:text-indigo-300 mt-0.5">
            {showShot ? 'Hide' : 'View'} screenshot
          </button>
        )}
        {showShot && step.screenshot && <img src={step.screenshot} alt="step" className="mt-1 rounded border border-gray-600 w-full"/>}
      </div>
    </div>
  );
}

// ── Message bubble ────────────────────────────────────────────────────────────
// The `group` Tailwind class on the outer div enables `group-hover:opacity-100`
// on the timestamp span — hovering anywhere on the bubble reveals the time.
function Bubble({ msg }: { msg: Message }) {
  const [stepsOpen, setStepsOpen] = useState(true);
  const isUser = msg.role === 'user';
  return (
    <div className={`flex gap-2 group ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
      <div className={`flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs mt-0.5 ${isUser ? 'bg-indigo-600 text-white' : 'bg-gray-700 text-gray-300'}`}>
        {isUser
          ? <MicIcon size={12} color="white" strokeWidth={2} />
          : <span className="text-xs font-bold text-gray-300">AI</span>
        }
      </div>
      <div className={`flex-1 max-w-[85%] flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
        <div className={`rounded-2xl px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words ${isUser ? 'bg-indigo-600 text-white rounded-tr-sm' : 'bg-gray-800 text-gray-200 border border-gray-700 rounded-tl-sm'}`}>
          {/* Show bouncing dots while AI is typing, actual content once it arrives */}
          {msg.isTyping && !msg.content
            ? <span className="flex gap-1 py-0.5">{[0,1,2].map(i => <span key={i} className="w-1.5 h-1.5 bg-gray-500 rounded-full animate-bounce" style={{animationDelay:`${i*150}ms`}}/>)}</span>
            : msg.content}
        </div>
        {msg.steps && msg.steps.length > 0 && (
          <div className="w-full mt-1 border border-gray-700 rounded-lg overflow-hidden">
            <button onClick={() => setStepsOpen(o => !o)} className="w-full flex items-center justify-between px-3 py-1.5 bg-gray-800 text-xs text-gray-400 hover:bg-gray-750 transition-colors">
              <span>Steps ({msg.steps.length})</span><span>{stepsOpen ? '▲' : '▼'}</span>
            </button>
            {stepsOpen && <div className="px-3 py-1">{msg.steps.map(s => <StepRow key={s.id} step={s}/>)}</div>}
          </div>
        )}
        {/* Timestamp — hidden by default, revealed on hover via group-hover */}
        <span className="text-xs text-gray-600 mt-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
          {new Date(msg.timestamp).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}
        </span>
      </div>
    </div>
  );
}

// ── Settings view ─────────────────────────────────────────────────────────────
// Keeps a local copy of settings in state (`s`) so edits are staged and only
// persisted when the user explicitly clicks "Save Settings". This prevents
// half-finished changes from taking effect immediately.
function SettingsView({ init, onSave, onBack, onClear }: {
  init: Settings; onSave(s: Settings): void; onBack(): void; onClear(): void;
}) {
  const [s, setS] = useState<Settings>(init);
  const [showClaude, setShowClaude] = useState(false);
  const [showGemini, setShowGemini] = useState(false);
  const [saved, setSaved] = useState(false);
  // Computed-property shorthand: updates a single key without a separate setter per field
  const set = (k: keyof Settings, v: unknown) => setS(p => ({...p, [k]: v}));
  const save = () => { onSave(s); setSaved(true); setTimeout(() => setSaved(false), 2000); };
  // Shared Tailwind class string for all input/select fields
  const cls = 'w-full px-3 py-2 text-sm bg-gray-800 border border-gray-600 rounded-lg text-gray-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder-gray-600';

  return (
    <div className="flex flex-col h-screen bg-gray-900">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-700 flex-shrink-0">
        <button onClick={onBack} className="text-gray-400 hover:text-gray-200 text-sm px-2 py-1 rounded hover:bg-gray-800">← Back</button>
        <h2 className="font-semibold text-gray-200 flex-1 text-center">Settings</h2>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        <div>
          <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">AI Provider</label>
          <div className="grid grid-cols-2 gap-2">
            {(['claude', 'gemini'] as AIProvider[]).map(p => (
              <button key={p} onClick={() => set('provider', p)}
                className={`py-2.5 rounded-lg text-sm font-medium border transition-all ${s.provider === p ? 'bg-indigo-600 border-indigo-500 text-white' : 'bg-gray-800 border-gray-700 text-gray-400 hover:border-gray-500 hover:text-gray-200'}`}>
                {p === 'claude' ? '🟣 Claude' : '🔵 Gemini'}
              </button>
            ))}
          </div>
        </div>
        {/* Claude section dims when Gemini is selected (opacity-60) */}
        <div className={`space-y-3 rounded-lg p-3 border transition-all ${s.provider === 'claude' ? 'border-indigo-700 bg-indigo-900/10' : 'border-gray-700 bg-gray-800/30 opacity-60'}`}>
          <p className="text-xs font-semibold text-gray-300">🟣 Claude (Anthropic)</p>
          <div>
            <label className="block text-xs text-gray-400 mb-1">API Key</label>
            <div className="relative">
              <input type={showClaude ? 'text' : 'password'} value={s.claudeApiKey} onChange={e => set('claudeApiKey', e.target.value)} placeholder="sk-ant-..." className={`${cls} pr-8`}/>
              <button onClick={() => setShowClaude(v => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 text-xs">{showClaude ? '🙈' : '👁'}</button>
            </div>
            <p className="text-xs text-gray-500 mt-1">console.anthropic.com</p>
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Model</label>
            <select value={s.claudeModel} onChange={e => set('claudeModel', e.target.value)} className={cls}>
              <option value="claude-sonnet-4-20250514">Claude Sonnet 4 (Recommended)</option>
              <option value="claude-3-5-haiku-20241022">Claude Haiku 3.5 (Faster)</option>
              <option value="claude-opus-4-5">Claude Opus 4.5 (Most capable)</option>
            </select>
          </div>
        </div>
        {/* Gemini section dims when Claude is selected */}
        <div className={`space-y-3 rounded-lg p-3 border transition-all ${s.provider === 'gemini' ? 'border-blue-700 bg-blue-900/10' : 'border-gray-700 bg-gray-800/30 opacity-60'}`}>
          <p className="text-xs font-semibold text-gray-300">🔵 Gemini (Google)</p>
          <div>
            <label className="block text-xs text-gray-400 mb-1">API Key</label>
            <div className="relative">
              <input type={showGemini ? 'text' : 'password'} value={s.geminiApiKey} onChange={e => set('geminiApiKey', e.target.value)} placeholder="AIza..." className={`${cls} pr-8`}/>
              <button onClick={() => setShowGemini(v => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 text-xs">{showGemini ? '🙈' : '👁'}</button>
            </div>
            <p className="text-xs text-gray-500 mt-1">aistudio.google.com/apikey</p>
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Model</label>
            <select value={s.geminiModel} onChange={e => set('geminiModel', e.target.value)} className={cls}>
              <option value="gemini-2.5-flash">Gemini 2.5 Flash (Recommended)</option>
              <option value="gemini-2.5-flash-lite-preview-06-17">Gemini 2.5 Flash Lite (Fastest)</option>
              <option value="gemini-2.5-pro">Gemini 2.5 Pro (Most capable)</option>
            </select>
          </div>
        </div>
        <hr className="border-gray-700"/>
        {/* Render toggle switches from a data array to avoid repetitive JSX */}
        {([
          ['voiceOutputEnabled', 'Speak responses aloud', ''],
          ['autoApproveLow',     'Auto-approve low-risk', 'Reading, scrolling, opening tabs'],
          ['autoApproveMedium',  'Auto-approve medium-risk', 'Clicking, filling inputs'],
        ] as [keyof Settings, string, string][]).map(([k, label, desc]) => (
          <label key={k} className="flex items-start gap-3 cursor-pointer">
            <div className="relative mt-0.5 flex-shrink-0">
              {/* sr-only hides the real checkbox; the styled div below is the visual toggle */}
              <input type="checkbox" checked={s[k] as boolean} onChange={e => set(k, e.target.checked)} className="sr-only"/>
              <div className={`w-8 h-4 rounded-full transition-colors ${s[k] ? 'bg-indigo-500' : 'bg-gray-600'}`}>
                <div className={`absolute top-0.5 w-3 h-3 bg-white rounded-full shadow transition-transform ${s[k] ? 'translate-x-4' : 'translate-x-0.5'}`}/>
              </div>
            </div>
            <div><p className="text-sm text-gray-200">{label}</p>{desc && <p className="text-xs text-gray-500">{desc}</p>}</div>
          </label>
        ))}
        <div>
          <label className="block text-xs text-gray-400 mb-1">Silence timeout: <span className="text-indigo-400">{(s.silenceMs/1000).toFixed(1)}s</span></label>
          <input type="range" min={500} max={3000} step={100} value={s.silenceMs} onChange={e => set('silenceMs', +e.target.value)} className="w-full accent-indigo-500"/>
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">Speech speed: <span className="text-indigo-400">{s.speechRate.toFixed(1)}x</span></label>
          <input type="range" min={0.5} max={2} step={0.1} value={s.speechRate} onChange={e => set('speechRate', +e.target.value)} className="w-full accent-indigo-500"/>
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">Max steps: <span className="text-indigo-400">{s.maxSteps}</span></label>
          <input type="range" min={5} max={50} value={s.maxSteps} onChange={e => set('maxSteps', +e.target.value)} className="w-full accent-indigo-500"/>
        </div>
        <hr className="border-gray-700"/>
        <button onClick={() => { if (confirm('Clear all conversation history?')) onClear(); }} className="flex items-center gap-2 px-3 py-2 text-sm text-red-400 hover:bg-red-900/20 rounded-lg border border-red-800 transition-colors w-full">🗑 Clear history</button>
        <button onClick={() => { if (confirm('Reset all settings to defaults?')) { onSave({ ...DEFAULT_SETTINGS }); } }} className="flex items-center gap-2 px-3 py-2 text-sm text-orange-400 hover:bg-orange-900/20 rounded-lg border border-orange-800 transition-colors w-full">↺ Reset to defaults</button>
      </div>
      <div className="px-4 py-3 border-t border-gray-700 flex-shrink-0">
        <button onClick={save} className={`w-full py-2 rounded-lg text-sm font-medium transition-colors ${saved ? 'bg-emerald-600 text-white' : 'bg-indigo-600 hover:bg-indigo-500 text-white'}`}>{saved ? '✓ Saved!' : 'Save Settings'}</button>
      </div>
    </div>
  );
}

// ── Main Popup ────────────────────────────────────────────────────────────────
// Root component. Owns all shared state and wires together voice capture,
// the background service worker, and the chat/settings views.
export function Popup(): React.ReactElement {
  const [messages, setMessages]       = useState<Message[]>([]);
  const [isListening, setListening]   = useState(false);
  const [liveText, setLiveText]       = useState('');       // partial transcript shown while speaking
  const [isProcessing, setProcessing] = useState(false);   // AI is working on a task
  const [isSpeaking, setSpeaking]     = useState(false);   // TTS is reading a response aloud
  const [status, setStatus]           = useState('');       // status text below messages
  const [voiceErr, setVoiceErr]       = useState('');       // mic error message
  const [settings, setSettings]       = useState<Settings>(DEFAULT_SETTINGS);
  const [view, setView]               = useState<'chat' | 'settings'>('chat');
  const [micPermission, setMicPerm]   = useState<'unknown' | 'granted' | 'denied'>('unknown');
  // hasSpoken flips true on the first message — triggers the mic slide-up animation
  const [hasSpoken, setHasSpoken]     = useState(false);

  const voiceRef    = useRef<VoiceControls | null>(null);  // voice capture controller
  const synthRef    = useRef<SpeechSynthesisUtterance | null>(null); // active TTS utterance
  const bottomRef   = useRef<HTMLDivElement>(null);        // scroll anchor at bottom of messages

  // settingsRef mirrors the settings state so callbacks (speakText, voice handlers)
  // always read the latest value without needing to be recreated on every render.
  // This avoids stale closure bugs in memoized functions.
  const settingsRef = useRef(settings);
  useEffect(() => { settingsRef.current = settings; }, [settings]);

  // Load saved settings from Chrome storage on mount.
  // Merges over DEFAULT_SETTINGS so any new fields added later always have a value.
  useEffect(() => {
    chrome.storage.local.get(SETTINGS_KEY).then(r => {
      if (r[SETTINGS_KEY]) setSettings({ ...DEFAULT_SETTINGS, ...r[SETTINGS_KEY] });
    }).catch(() => {});
  }, []);

  // Query the browser's mic permission state and watch for changes.
  // Used to decide whether to start the mic directly or open the permission page.
  useEffect(() => {
    navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(result => {
      const map = (s: string) => s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'unknown';
      setMicPerm(map(result.state));
      result.onchange = () => setMicPerm(map(result.state));
    }).catch(() => {});
  }, []);

  // Auto-start the mic as soon as permission is confirmed — no tap needed.
  // The 400ms delay gives the UI time to render before the mic activates.
  useEffect(() => {
    if (micPermission === 'granted' && voiceRef.current?.supported && !isListening && !isProcessing) {
      setTimeout(() => voiceRef.current?.start(), 400);
    }
  }, [micPermission]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the latest message visible as new content is appended
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, status]);

  /**
   * speakText — reads a string aloud via the browser's TTS.
   * Uses settingsRef (not settings) so the callback never goes stale inside
   * the memoized function even when settings change between renders.
   * After speaking finishes, auto-restarts the mic for hands-free follow-up.
   */
  const speakText = useCallback((text: string) => {
    if (!settingsRef.current.voiceOutputEnabled || !text.trim()) return;
    window.speechSynthesis?.cancel(); // stop any currently playing speech
    const utt = new SpeechSynthesisUtterance(text);
    utt.rate   = settingsRef.current.speechRate;
    utt.volume = settingsRef.current.speechVolume;
    utt.onstart = () => setSpeaking(true);
    utt.onend   = () => {
      setSpeaking(false);
      synthRef.current = null;
      // Auto-restart mic after AI finishes speaking so the user can respond
      // hands-free without tapping the mic button again.
      if (voiceRef.current?.supported && !isProcessing) {
        setTimeout(() => voiceRef.current?.start(), 300);
      }
    };
    utt.onerror = () => { setSpeaking(false); synthRef.current = null; };
    synthRef.current = utt;
    window.speechSynthesis?.speak(utt);
  }, [isProcessing]);

  /**
   * sendMessage — adds the user message to the chat and forwards it to the
   * background service worker which runs the AI pipeline.
   * setHasSpoken(true) on the first call triggers the bottom-bar slide-up animation.
   */
  const sendMessage = useCallback((text: string) => {
    if (!text.trim() || isProcessing) return;
    setHasSpoken(true); // triggers mic slide-down animation on first message
    setMessages(prev => [...prev, { id: uid(), role: 'user', content: text, timestamp: Date.now() }]);
    setLiveText('');
    setProcessing(true);
    setStatus('Thinking...');
    chrome.runtime.sendMessage({ type: 'USER_MESSAGE', text }).catch(e => {
      setProcessing(false); setStatus('');
      setMessages(prev => [...prev, { id: uid(), role: 'assistant', content: `Error: ${String(e)}`, timestamp: Date.now() }]);
    });
  }, [isProcessing]);

  // Listen for messages pushed from the background service worker.
  // The cleanup function removes the listener when the component unmounts.
  useEffect(() => {
    const listener = (msg: Record<string, unknown>) => {
      switch (msg.type) {
        // RESPONSE — final answer; replaces any PARTIAL bubble and triggers TTS
        case 'RESPONSE': {
          const mid = (msg.msgId as string) || uid();
          setMessages(prev => {
            const exists = prev.find(m => m.id === mid);
            const content = (msg.chat as string) || '';
            if (exists) return prev.map(m => m.id === mid ? { ...m, content, isTyping: false } : m);
            return [...prev, { id: mid, role: 'assistant', content, timestamp: Date.now() }];
          });
          setProcessing(false); setStatus('');
          if (msg.speak) speakText(msg.speak as string);
          break;
        }
        // PARTIAL — streaming chunk while tools are running; shows live content
        // with isTyping:true so the bubble shows a typing indicator until done
        case 'PARTIAL': {
          const mid = (msg.msgId as string) || uid();
          const content = (msg.chat as string) || '';
          setMessages(prev => {
            const exists = prev.find(m => m.id === mid);
            if (exists) return prev.map(m => m.id === mid ? { ...m, content } : m);
            return [...prev, { id: mid, role: 'assistant', content, timestamp: Date.now(), isTyping: true }];
          });
          break;
        }
        // STEP — one tool call update (running → done/failed).
        // Steps are attached to the same message bubble as the final RESPONSE
        // so the user can see exactly what the agent did to produce the answer.
        case 'STEP': {
          const mid = (msg.msgId as string) || uid();
          const step = msg.step as Step;
          setMessages(prev => {
            const exists = prev.find(m => m.id === mid);
            if (!exists) return [...prev, { id: mid, role: 'assistant', content: '', timestamp: Date.now(), steps: [step], isTyping: true }];
            return prev.map(m => {
              if (m.id !== mid) return m;
              // Update existing step by id, or append if new
              const steps = (m.steps || []).map(s => s.id === step.id ? step : s);
              if (!steps.find(s => s.id === step.id)) steps.push(step);
              return { ...m, steps };
            });
          });
          break;
        }
        case 'STATUS': setStatus(msg.text as string); break;
        case 'MIC_PERMISSION_GRANTED':
          setMicPerm('granted');
          setVoiceErr('');
          setTimeout(() => voiceRef.current?.start(), 300);
          break;
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [speakText]);

  // Init voice capture — recreated whenever silenceMs or sendMessage changes
  // so the closure inside createVoiceCapture always has the latest values.
  useEffect(() => {
    voiceRef.current = createVoiceCapture({
      onTranscript: (t) => {
        setListening(false); setLiveText('');
        // If AI is speaking when the user starts talking, pause it immediately
        if (synthRef.current && window.speechSynthesis?.speaking) {
          window.speechSynthesis.pause(); setSpeaking(false);
        }
        sendMessage(t);
      },
      onLive: (t) => {
        setLiveText(t);
        // Pause TTS as soon as the user starts speaking (barge-in)
        if (synthRef.current && window.speechSynthesis?.speaking) {
          window.speechSynthesis.pause(); setSpeaking(false);
        }
      },
      onError: (e) => { setVoiceErr(e); setListening(false); },
      onState: (l) => { setListening(l); if (!l) setLiveText(''); },
      silenceMs: settings.silenceMs,
    });
  }, [settings.silenceMs, sendMessage]);

  const toggleMic = useCallback(() => {
    if (!voiceRef.current?.supported) { setVoiceErr('Speech recognition not supported. Please use Chrome.'); return; }
    if (isListening) { voiceRef.current.stop(); return; }
    setVoiceErr('');
    if (micPermission === 'granted') {
      voiceRef.current.start();
    } else {
      // Chrome won't show the mic permission dialog from a popup — open a
      // dedicated full-page tab that can trigger the native permission prompt.
      chrome.tabs.create({ url: chrome.runtime.getURL('mic-permission.html'), active: true });
    }
  }, [isListening, micPermission]);

  const saveSettings = useCallback((s: Settings) => {
    setSettings(s);
    chrome.storage.local.set({ [SETTINGS_KEY]: s }).catch(() => {});
    chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: s }).catch(() => {});
  }, []);

  const clearHistory = useCallback(() => {
    setMessages([]); setHasSpoken(false);
    chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' }).catch(() => {});
  }, []);

  // Derived values used in the render
  const hasApiKey = settings.provider === 'claude' ? !!settings.claudeApiKey : !!settings.geminiApiKey;
  const providerLabel = settings.provider === 'claude' ? '🟣 Claude' : '🔵 Gemini';

  const EXAMPLES = [
    'Search Google for React interview questions',
    'Find cheapest flights to NYC for June 15',
    "Summarize what's on this page",
    'Find mechanical keyboards under $50 on Amazon',
  ];

  // Show settings screen instead of chat when requested
  if (view === 'settings') {
    return <SettingsView init={settings} onSave={saveSettings} onBack={() => setView('chat')} onClear={() => { clearHistory(); setView('chat'); }}/>;
  }

  return (
    <div className="flex flex-col h-screen bg-gray-900 text-white">

      {/* ── Header ── */}
      <header className="flex items-center justify-between px-4 py-3 border-b border-gray-700 flex-shrink-0 bg-gray-900">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-full bg-indigo-600 flex items-center justify-center">
            <MicIcon size={14} color="white" strokeWidth={2} />
          </div>
          <span className="font-semibold text-gray-200 text-sm">AI Desktop Assistant</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs px-2 py-0.5 rounded-full bg-gray-800 border border-gray-700 text-gray-500">{providerLabel}</span>
          <button onClick={() => setView('settings')} title="Settings" className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-800 hover:text-gray-300 transition-colors">⚙</button>
        </div>
      </header>

      {/* ── Messages area ── */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">

        {/* Empty state — shown before the first message with a big centered mic */}
        {messages.length === 0 && !hasSpoken && (
          <div className="flex flex-col items-center justify-center h-full text-center px-4 py-6">
            {/* Big mic orb with ripple rings */}
            <div className="relative flex items-center justify-center mb-6">
              {(isListening || micPermission === 'granted') && !isProcessing && (
                <RippleRings color={isListening ? '#ef4444' : '#6366f1'} />
              )}
              <button
                onClick={toggleMic}
                className={`relative z-10 w-20 h-20 rounded-full flex items-center justify-center transition-all duration-300 shadow-2xl ${
                  isListening ? 'bg-red-600 shadow-red-900/60 scale-110' : 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-900/60 hover:scale-105'
                }`}
              >
                {isListening
                  ? <WaveformBars active={true} color="white" />
                  : <MicIcon size={36} color="white" strokeWidth={1.5} />
                }
              </button>
            </div>

            {/* Live transcript shown while listening in the empty state */}
            {isListening && liveText && (
              <p className="text-base text-white font-medium mb-4 max-w-xs">{liveText}</p>
            )}

            <p className="text-sm text-gray-500 mb-6">
              {isListening ? 'Listening — stop speaking to send'
                : micPermission === 'granted' ? 'Listening... speak your command'
                : 'Tap the mic and speak — I\'ll control your browser'}
            </p>

            {/* Clickable example prompts — tap to send without speaking */}
            {!isListening && (
              <div className="space-y-2 w-full max-w-xs">
                {EXAMPLES.map(ex => (
                  <button key={ex} onClick={() => sendMessage(ex)}
                    className="w-full text-left px-3 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 hover:border-indigo-600 rounded-lg text-xs text-gray-400 hover:text-gray-200 transition-all cursor-pointer">
                    "{ex}"
                  </button>
                ))}
              </div>
            )}

            {!hasApiKey && (
              <button onClick={() => setView('settings')} className="mt-4 px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white text-xs rounded-lg transition-colors font-medium">
                ⚠ Add your API key in Settings
              </button>
            )}
          </div>
        )}

        {/* Chat message bubbles */}
        {messages.map(m => <Bubble key={m.id} msg={m}/>)}

        {/* Spinning status indicator shown while the AI is working */}
        {status && (
          <div className="flex items-center gap-2 text-xs text-gray-500 pl-8">
            <span className="animate-spin inline-block">⟳</span> {status}
          </div>
        )}

        {/* Invisible scroll anchor — scrollIntoView() keeps the latest message visible */}
        <div ref={bottomRef}/>
      </div>

      {/* ── Bottom bar ──
          Hidden below the viewport (translateY 100%) before the first message.
          Once hasSpoken flips true it animates to translateY(0) with a spring
          cubic-bezier so it bounces slightly into place. */}
      <div
        className="border-t border-gray-700 px-3 py-3 flex-shrink-0 bg-gray-900"
        style={{
          transform: hasSpoken ? 'translateY(0)' : 'translateY(100%)',
          opacity: hasSpoken ? 1 : 0,
          transition: 'transform 0.45s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease',
          pointerEvents: hasSpoken ? 'auto' : 'none',
        }}
      >
        {/* Live transcript bar — shown while mic is active */}
        {isListening && (
          <div className="mb-2 px-3 py-2 bg-gray-800 border border-indigo-700 rounded-xl flex items-center gap-2 min-h-[36px]">
            <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse flex-shrink-0"/>
            <MicIcon size={14} color="#818cf8" strokeWidth={2} />
            <p className="text-sm text-indigo-300 flex-1 truncate">{liveText || 'Listening...'}</p>
          </div>
        )}

        {/* Speaking indicator with green waveform — shown while TTS is playing */}
        {isSpeaking && !isListening && (
          <div className="mb-2 px-3 py-1.5 bg-emerald-900/20 border border-emerald-800 rounded-xl flex items-center gap-2">
            <WaveformBars active={true} color="#10b981" />
            <button onClick={() => { window.speechSynthesis?.cancel(); setSpeaking(false); }} className="text-xs text-emerald-500 hover:text-emerald-300 ml-auto">stop</button>
          </div>
        )}

        {/* Voice error message */}
        {voiceErr && (
          <div className="mb-2 px-3 py-2 bg-red-900/20 border border-red-800 rounded-xl text-xs text-red-300">
            {voiceErr}
          </div>
        )}

        {/* Mic button row — Stop button on left when processing, mic centered */}
        <div className="flex items-center justify-between">
          {isProcessing ? (
            <button
              onClick={() => chrome.runtime.sendMessage({ type: 'STOP' }).catch(() => {})}
              className="flex items-center gap-2 px-3 py-2 bg-red-700 hover:bg-red-600 text-white text-xs rounded-lg transition-colors"
            >
              ⏹ Stop
            </button>
          ) : (
            <div/> // spacer to keep mic centered
          )}

          {/* Small mic button — indigo idle, red when listening */}
          <div className="flex flex-col items-center gap-1 mx-auto">
            <div className="relative flex items-center justify-center">
              {isListening && <RippleRings color="#ef4444" />}
              <button
                onClick={toggleMic}
                disabled={isProcessing}
                className={`relative z-10 w-12 h-12 rounded-full flex items-center justify-center transition-all duration-300 shadow-lg ${
                  isProcessing ? 'bg-gray-800 text-gray-600 cursor-not-allowed'
                    : isListening ? 'bg-red-600 shadow-red-900/50 scale-110'
                    : 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-900/50 hover:scale-105'
                }`}
              >
                <MicIcon size={22} color="white" strokeWidth={1.8} />
              </button>
            </div>
            <p className="text-xs text-gray-700">
              {isListening ? 'Listening...' : isProcessing ? 'Processing...' : 'Tap · Ctrl+Shift+V'}
            </p>
          </div>

          <div/> {/* spacer to balance the layout */}
        </div>
      </div>

    </div>
  );
}
