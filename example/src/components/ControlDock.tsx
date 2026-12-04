import { ChevronDown, ChevronUp, Loader2, Play, SlidersHorizontal, Square, Volume2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { isCachedDemoLine } from '../audio/cachedDemo';
import {
  EXPRESSION_OPTIONS,
  RENDER_MODE_OPTIONS,
  SAMPLE_HORROR_LINES,
  VOICE_PERSONA_OPTIONS,
  type AvatarPlaybackState,
  type ExpressionId,
  type RenderMode,
  type VoicePersonaId,
} from '../avatar/types';

export interface ControlDockProps {
  text: string;
  onTextChange: (value: string) => void;
  expression: ExpressionId;
  onExpressionChange: (expr: ExpressionId) => void;
  voicePersona: VoicePersonaId;
  onVoicePersonaChange: (voice: VoicePersonaId) => void;
  renderMode: RenderMode;
  onRenderModeChange: (mode: RenderMode) => void;
  playbackState: AvatarPlaybackState;
  errorMessage: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSpeak: () => void;
  onStop: () => void;
  onLocalPreview: () => void;
  onPlayCachedDemo: () => void;
  onSelectSample: (line: string) => void;
}

export function ControlDock({
  text,
  onTextChange,
  expression,
  onExpressionChange,
  voicePersona,
  onVoicePersonaChange,
  renderMode,
  onRenderModeChange,
  playbackState,
  errorMessage,
  collapsed,
  onToggleCollapse,
  onSpeak,
  onStop,
  onLocalPreview,
  onPlayCachedDemo,
  onSelectSample,
}: ControlDockProps) {
  const [mobileOptionsOpen, setMobileOptionsOpen] = useState(false);
  const isLoading = playbackState === 'loading';
  const isSpeaking = playbackState === 'speaking';
  const activeIsCached = isCachedDemoLine(text);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (isSpeaking) {
      onStop();
    } else if (!isLoading) {
      onSpeak();
    }
  };

  return (
    <section
      aria-label="Avatar speech and expression controls"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[min(1020px,94vw)] pointer-events-none"
    >
      {/* Collapse / Expand tab attached cleanly to the top edge of the bottom dock */}
      <div className="flex justify-center mb-2 pointer-events-auto">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-[#B8ABA0] hover:text-[#F0E8DE] bg-[#120E0E]/92 border border-[#2C2321] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {collapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Show Controls</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Hide Controls</span>
            </>
          )}
        </button>
      </div>

      {/* Unified bottom control dock — solid translucent dark surface (no backdrop-blur over WebGL) */}
      <div
        className={`pointer-events-auto bg-[#0D0A0A]/94 border border-[#2A2220] rounded-xl shadow-[0_18px_48px_rgba(0,0,0,0.78)] transition-all duration-200 overflow-hidden ${
          collapsed
            ? 'opacity-0 translate-y-6 pointer-events-none h-0 border-0 p-0'
            : 'opacity-100 translate-y-0 p-3.5 sm:p-5'
        }`}
      >
        {/* Honest server error notice with instant Cached Demo & Local Voice buttons */}
        {errorMessage && (
          <div
            role="alert"
            className="mb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3.5 py-2.5 bg-[#231012] border border-[#5A2025] rounded-lg text-xs text-[#F2CFCB] max-w-full overflow-hidden"
          >
            <span className="leading-relaxed break-words min-w-0 flex-1">{errorMessage}</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onPlayCachedDemo}
                className="px-3 py-1.5 text-xs font-medium text-[#FAF5EE] bg-[#8B1E24] hover:bg-[#A1232A] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Play Cached Demo
              </button>
              <button
                type="button"
                onClick={onLocalPreview}
                className="px-3 py-1.5 text-xs font-medium text-[#F5EFE6] bg-[#3A171B] hover:bg-[#4F1F25] border border-[#6E2A31] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Local Voice
              </button>
            </div>
          </div>
        )}

        {/* Primary Speech Input Form */}
        <form
          onSubmit={handleSubmit}
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
        >
          <label htmlFor="horror-speech-input" className="sr-only">
            Text for the avatar to speak
          </label>
          <input
            id="horror-speech-input"
            type="text"
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            maxLength={500}
            placeholder="Type what she should say in the dark..."
            className="flex-1 min-w-0 h-11 px-4 bg-[#161111] border border-[#302624] focus:border-[#7B282E] rounded-lg text-sm text-[#EFE7DC] placeholder:text-[#786C63] transition-colors"
          />

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileOptionsOpen((o) => !o)}
              aria-expanded={mobileOptionsOpen}
              aria-label="Toggle expression and voice options"
              className="md:hidden h-11 px-3 inline-flex items-center justify-center gap-1.5 bg-[#161111] border border-[#302624] text-[#C5B8AC] text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Style</span>
            </button>

            <button
              type="button"
              onClick={onLocalPreview}
              disabled={isLoading}
              title="Speak any custom text locally using browser voice with zero API quota"
              className="h-11 px-3.5 inline-flex items-center justify-center gap-1.5 bg-[#161111] hover:bg-[#1E1716] disabled:opacity-60 border border-[#302624] text-[#C5B8AC] hover:text-[#F0E8DE] text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Local Voice</span>
            </button>

            {isSpeaking ? (
              <button
                type="submit"
                className="flex-1 sm:flex-initial h-11 px-5 inline-flex items-center justify-center gap-2 bg-[#2B1517] hover:bg-[#3A1C1F] border border-[#6E2A31] text-[#F5EFE6] text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={isLoading}
                className="flex-1 sm:flex-initial h-11 px-5 inline-flex items-center justify-center gap-2 bg-[#8B1E24] hover:bg-[#A1232A] disabled:opacity-60 text-[#FAF5EE] text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Conjuring...</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4" aria-hidden="true" />
                    <span>{activeIsCached ? 'Play Demo' : 'Speak'}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </form>

        {/* Quick Sample Horror Lines */}
        <div className="mt-2.5 flex items-center gap-3 overflow-x-auto pb-0.5 text-xs">
          <span className="text-[#7D7168] shrink-0">Try:</span>
          {SAMPLE_HORROR_LINES.map((line, idx) => {
            const cached = isCachedDemoLine(line);
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onSelectSample(line)}
                className="inline-flex items-center gap-1.5 text-left text-[#A89B8F] hover:text-[#EFE7DC] underline-offset-4 hover:underline transition-colors max-w-[300px] shrink-0 cursor-pointer"
                title={cached ? `${line} (Instant cached horror voice — no API key required)` : line}
              >
                {cached && (
                  <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#241315] border border-[#562429] text-[#E6C3BE] no-underline shrink-0">
                    Cached
                  </span>
                )}
                <span className="truncate">&ldquo;{line}&rdquo;</span>
              </button>
            );
          })}
        </div>

        {/* Controls Grid: Expression, Horror Voice Persona, and 3D Rendering Mode */}
        <div
          className={`${
            mobileOptionsOpen ? 'block' : 'hidden'
          } md:block`}
        >
          <div className="my-3.5 h-px bg-[#241D1B]" />

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            {/* Expression Selector */}
            <div className="min-w-0 md:col-span-4 flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#8C7F74]">Expression</span>
              <div
                role="group"
                aria-label="Facial expression"
                className="flex items-center gap-1 p-1 bg-[#151010] border border-[#251E1C] rounded-lg overflow-x-auto"
              >
                {EXPRESSION_OPTIONS.map((opt) => {
                  const active = opt.id === expression;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onExpressionChange(opt.id)}
                      className={`flex-1 px-2 py-1.5 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-[#2A2120] text-[#F5EFE6] border border-[#443532]'
                          : 'text-[#9B8E82] hover:text-[#E8DFD3] border border-transparent'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Horror Voice Persona */}
            <div className="min-w-0 md:col-span-3 flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#8C7F74]">Horror Voice</span>
              <div
                role="group"
                aria-label="Horror voice style"
                className="flex items-center gap-1 p-1 bg-[#151010] border border-[#251E1C] rounded-lg overflow-x-auto"
              >
                {VOICE_PERSONA_OPTIONS.map((opt) => {
                  const active = opt.id === voicePersona;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onVoicePersonaChange(opt.id)}
                      className={`flex-1 px-2 py-1.5 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-[#2A2120] text-[#F5EFE6] border border-[#443532]'
                          : 'text-[#9B8E82] hover:text-[#E8DFD3] border border-transparent'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3D Model & Renderer Switcher */}
            <div className="min-w-0 md:col-span-5 flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#8C7F74]">3D Model</span>
              <div
                role="group"
                aria-label="3D rendering technology"
                className="flex items-center gap-1 p-1 bg-[#151010] border border-[#251E1C] rounded-lg overflow-x-auto"
              >
                {RENDER_MODE_OPTIONS.map((opt) => {
                  const active = opt.id === renderMode;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onRenderModeChange(opt.id)}
                      className={`flex-1 px-2 py-1.5 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-[#2A2120] text-[#F5EFE6] border border-[#443532]'
                          : 'text-[#9B8E82] hover:text-[#E8DFD3] border border-transparent'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
