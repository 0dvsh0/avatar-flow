import { RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CACHED_DEMO_CLIP, findCachedDemoClip } from './audio/cachedDemo';
import { HorrorVoiceEngine } from './audio/horrorVoice';
import {
  SAMPLE_HORROR_LINES,
  type AvatarPlaybackState,
  type ExpressionId,
  type RenderMode,
  type VisemeTimeline,
  type VoicePersonaId,
} from './avatar/types';
import { buildVisemeTimeline } from './avatar/visemes';
import { AvatarStage } from './components/AvatarStage';
import { ControlDock } from './components/ControlDock';

export default function App() {
  const [text, setText] = useState<string>(DEFAULT_CACHED_DEMO_CLIP.text);
  const [spokenSubtitle, setSpokenSubtitle] = useState<string>('');
  const [expression, setExpression] = useState<ExpressionId>('dread');
  const [voicePersona, setVoicePersona] = useState<VoicePersonaId>('possessed_nun');
  const [renderMode, setRenderMode] = useState<RenderMode>('relief');
  const [playbackState, setPlaybackState] = useState<AvatarPlaybackState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<VisemeTimeline | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [ambienceOn, setAmbienceOn] = useState<boolean>(false);
  const [resetCameraSignal, setResetCameraSignal] = useState<number>(0);

  const voiceEngine = useMemo(() => new HorrorVoiceEngine(), []);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      voiceEngine.dispose();
    };
  }, [voiceEngine]);

  // Keyboard shortcut: 'H' toggles Cinema / Hide Controls when input is not focused
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (isTyping) return;
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    voiceEngine.stop();
    setPlaybackState('idle');
    setSpokenSubtitle('');
  }, [voiceEngine]);

  const handleToggleAmbience = useCallback(() => {
    setAmbienceOn((prev) => {
      const next = !prev;
      voiceEngine.setAmbienceEnabled(next);
      return next;
    });
  }, [voiceEngine]);

  const startLocalPreview = useCallback(
    (lineToSpeak: string) => {
      const trimmed = lineToSpeak.trim();
      if (!trimmed) {
        setErrorMessage('Enter a line of text before speaking.');
        return;
      }
      abortRef.current?.abort();
      voiceEngine.stop();
      setErrorMessage(null);
      const tl = buildVisemeTimeline(trimmed);
      setTimeline(tl);
      setSpokenSubtitle(trimmed);
      setPlaybackState('speaking');

      voiceEngine.playLocalPreview(trimmed, tl.duration, {
        onEnded: () => {
          setPlaybackState('idle');
          setSpokenSubtitle('');
        },
      });
    },
    [voiceEngine]
  );

  const speakLine = useCallback(
    async (lineToSpeak: string) => {
      const trimmed = lineToSpeak.trim();
      if (!trimmed) {
        setErrorMessage('Enter a line of text for the portrait to speak.');
        return;
      }

      // Warm AudioContext & convolution reverb synchronously inside the click gesture
      voiceEngine.prepareForSpeech();
      abortRef.current?.abort();
      voiceEngine.stop();
      setErrorMessage(null);
      setPlaybackState('loading');

      const controller = new AbortController();
      abortRef.current = controller;

      // Precompute text emotional cues (intensity & inquisitive tilt) right away
      const textCueTimeline = buildVisemeTimeline(trimmed);
      setTimeline(textCueTimeline);

      try {
        // Instant zero-API / zero-quota playback for bundled cached horror demo recordings
        const cachedDemo = findCachedDemoClip(trimmed);
        const res = cachedDemo
          ? await fetch(cachedDemo.pcmUrl, { signal: controller.signal })
          : await fetch('/api/speak/stream', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                text: trimmed,
                voicePersona,
                expression,
              }),
              signal: controller.signal,
            });

        if (!res.ok) {
          let errMsg = 'Voice synthesis request failed on the server.';
          try {
            const payload = (await res.json()) as { error?: string };
            if (payload?.error) errMsg = payload.error;
          } catch {
            // Non-JSON error
          }
          throw new Error(errMsg);
        }

        await voiceEngine.playPcmStream(res, voicePersona, trimmed, {
          onFirstAudio: () => {
            setSpokenSubtitle(trimmed);
            setPlaybackState('speaking');
          },
          onEnded: () => {
            setPlaybackState('idle');
            setSpokenSubtitle('');
          },
        });
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to reach horror voice synthesis service.';
        setErrorMessage(message);
        setPlaybackState('error');
        setSpokenSubtitle('');
      }
    },
    [expression, voiceEngine, voicePersona]
  );

  const handlePlayCachedDemo = useCallback(() => {
    setText(DEFAULT_CACHED_DEMO_CLIP.text);
    void speakLine(DEFAULT_CACHED_DEMO_CLIP.text);
  }, [speakLine]);

  const handleSelectSample = useCallback(
    (line: string) => {
      setText(line);
      setErrorMessage(null);
    },
    []
  );

  return (
    <main
      data-avatar-state={playbackState}
      data-expression={expression}
      data-render-mode={renderMode}
      className="relative w-screen h-screen overflow-hidden bg-[#070606] text-[#E8DFD3]"
    >
      {/* Full-Viewport 3D Horror Avatar Stage */}
      <AvatarStage
        expression={expression}
        renderMode={renderMode}
        speaking={playbackState === 'speaking'}
        timeline={timeline}
        voiceEngine={voiceEngine}
        resetCameraSignal={resetCameraSignal}
      />

      {/* Minimal Top Bar — unobtrusive, single-line controls, zero clutter */}
      <header className="fixed top-0 inset-x-0 z-20 flex items-center justify-between gap-6 px-5 sm:px-7 py-4 pointer-events-none">
        <h1 className="font-display text-lg sm:text-xl font-semibold tracking-[0.26em] text-[#EAE1D5] whitespace-nowrap shrink-0 pointer-events-auto">
          VALAK
        </h1>

        <div className="flex items-center gap-2.5 pointer-events-auto">
          <button
            type="button"
            onClick={handleToggleAmbience}
            aria-pressed={ambienceOn}
            aria-label={ambienceOn ? 'Mute crypt ambience' : 'Enable crypt ambience'}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              ambienceOn
                ? 'bg-[#261617]/92 border-[#6A282D] text-[#F5EFE6]'
                : 'bg-[#120E0E]/88 border-[#2A2220] text-[#B8ABA0] hover:text-[#F0E8DE]'
            }`}
          >
            {ambienceOn ? (
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>Ambience</span>
          </button>

          <button
            type="button"
            onClick={() => setResetCameraSignal((n) => n + 1)}
            aria-label="Reset camera view"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-[#120E0E]/88 border border-[#2A2220] text-[#B8ABA0] hover:text-[#F0E8DE] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Reset View</span>
          </button>
        </div>
      </header>

      {/* Spoken Subtitle Caption (floats cleanly above the Hide Controls tab while speaking) */}
      {spokenSubtitle && playbackState === 'speaking' && (
        <div
          aria-live="polite"
          className={`fixed left-1/2 -translate-x-1/2 z-20 max-w-[min(700px,88vw)] px-5 py-2.5 bg-[#090707]/88 border border-[#2C2320] rounded-lg text-center pointer-events-none transition-all duration-200 ${
            dockCollapsed ? 'bottom-16' : 'bottom-[215px] md:bottom-[268px]'
          }`}
        >
          <p className="font-display text-sm sm:text-base tracking-wide text-[#EFE6DA] leading-relaxed">
            &ldquo;{spokenSubtitle}&rdquo;
          </p>
        </div>
      )}

      {/* Unified Collapsible Bottom Control Dock */}
      <ControlDock
        text={text}
        onTextChange={setText}
        expression={expression}
        onExpressionChange={setExpression}
        voicePersona={voicePersona}
        onVoicePersonaChange={setVoicePersona}
        renderMode={renderMode}
        onRenderModeChange={setRenderMode}
        playbackState={playbackState}
        errorMessage={errorMessage}
        collapsed={dockCollapsed}
        onToggleCollapse={() => setDockCollapsed((c) => !c)}
        onSpeak={() => void speakLine(text)}
        onStop={handleStop}
        onLocalPreview={() => startLocalPreview(text)}
        onPlayCachedDemo={handlePlayCachedDemo}
        onSelectSample={handleSelectSample}
      />
    </main>
  );
}
