# Tutor Direct Answer on Highlight Bugfix Design

## Overview

The Explainer Buddy tutor unconditionally routes every turn through Socratic
question generation because `OUTPUT_INSTRUCTIONS` in `prompt_builder.py` enforces a
5–8 word question on every `spoken_text`, there is no code path that emits a turn
immediately when the learner uses "Ask about this" in reactive mode, and the active
plan step is not advanced to the highlighted concept before the prompt is built.

The fix introduces a `direct_answer` flag computed at the start of `start_turn` in
`turn.py`. When the flag is set, `build_turn_prompt` appends `ANSWER_INSTRUCTION`
(already defined in `prompt_builder.py`) instead of `QUESTION_INSTRUCTION`, and
`start_turn` emits the turn immediately rather than waiting for the stage timeout.
Socratic behavior on all other turns is not changed.

## Glossary

- **Bug_Condition (C)**: A turn where the learner asked an explicit question (ASR text
  satisfies `learner_question()`) AND an active highlight selection is present in the
  turn context, AND the context belongs to an Explainer Buddy stage.
- **Property (P)**: For turns where C holds, `spoken_text` is a plain explanatory
  sentence of at most 30 words; it does not end with a question mark and does not
  repeat the learner's question.
- **Preservation**: All turns where C does NOT hold must produce identical behaviour
  to the pre-fix code (Socratic question, 5–8 words, plan-step unchanged).
- **`OUTPUT_INSTRUCTIONS`**: The base JSON-output constraint string in
  `runtime/avatar_runtime/llm/prompt_builder.py` (line 44). It is not changed by this
  fix; the per-turn mode is set by the final `# Turn instruction` section.
- **`QUESTION_INSTRUCTION`**: The 5–8 word question constraint appended for ordinary
  Socratic turns (line 50 of `prompt_builder.py`).
- **`ANSWER_INSTRUCTION`**: The direct-explanation constraint appended for
  direct-answer turns (line 54 of `prompt_builder.py`). Already defined in the file.
- **`learner_question()`**: Function in `prompt_builder.py` (line 116) that returns
  the learner's text when it matches a question pattern, or `None` otherwise.
- **`_highlighted_passage()`**: Function in `prompt_builder.py` (line 132) that
  extracts the active selection from `selection`, `last_selection`, or `WORLD_EVENT`.
- **`_is_explainer_context()`**: Function in `prompt_builder.py` (line 128) that
  returns `True` only for stages in `EXPLAINER_STAGES`.
- **`TurnPipeline.start_turn()`**: Method in `runtime/avatar_runtime/session/turn.py`
  (line 212) that initiates a turn. The reactive-mode emit gap lives here.
- **`direct_answer` flag**: A boolean derived from `learner_question()` +
  `_highlighted_passage()` + `_is_explainer_context()` before the prompt is built.
  Passed through the payload so speculative prewarming can re-derive it.

## Bug Details

### Bug Condition

The bug manifests when the learner presses "Ask about this" in reactive mode while
PDF text is highlighted and then speaks an explicit question. The pipeline stores the
selection context but never calls `start_turn`, so the stage timeout fires and the
Socratic machinery runs with no awareness of the selection.

**Formal Specification:**

```
FUNCTION isBugCondition(payload)
  INPUT: payload — the turn_request payload dict
  OUTPUT: boolean

  context  := payload.get("context")
  stage    := context.get("stage") if context else None
  question := learner_question(transcript, context)   -- from prompt_builder
  passage  := _highlighted_passage(context)            -- from prompt_builder

  RETURN stage IN EXPLAINER_STAGES
         AND question IS NOT None
         AND passage IS NOT None
         AND turn NOT emitted immediately after selection stored
END FUNCTION
```

### Examples

- **Bug**: Learner highlights "Multi-head attention divides Q·K by √d" and asks
  "Can you explain this in simple terms?" — tutor replies "What do you think Q and K
  represent?" (Socratic, unrelated to the selection).
- **Bug**: "Ask about this" stores the selection; stage timeout fires 4 s later;
  tutor ignores the selection and asks a prerequisite-concept question.
- **Bug**: ASR drops the leading "Can you explain" so the utterance is "the
  highlighted text about multi-head attention in simple terms" — `QUESTION_INSTRUCTION`
  still fires because `learner_question()` falls through its `_QUESTION_START` regex.
- **Fixed (edge case)**: Learner highlights a passage but then makes a statement ("I
  think I understand now") — Socratic path is preserved because `learner_question()`
  returns `None`.

## Expected Behavior

### Preservation Requirements

**Unchanged behaviors:**

- All turns where `isBugCondition` is `False` must continue to use
  `QUESTION_INSTRUCTION` (5–8 word Socratic question). Requirement 18.2 is unaffected.
- Mouse interactions, button clicks, and all non-ASR input paths are not changed.
- `MAX_TURN_WORDS` enforcement in `lane_a.py` applies equally to direct-answer turns.
- The 30-word `spoken_text` cap enforced by the envelope schema and `LaneA` applies
  equally to direct-answer turns.
- Plan-step progression logic is unchanged; direct-answer turns do not advance the
  active plan step.
- CUDA memory allocation remains exclusively in `Avatar_Worker`.
- All 946 existing tests must continue to pass.

**Scope:** Every turn where the learner does not ask an explicit question, or where no
highlight selection is present, or where the context is not an Explainer Buddy stage,
is completely unaffected by this fix.

## Hypothesized Root Cause

1. **Missing turn-emit in reactive mode**: `TurnPipeline.handle_message` only calls
   `start_turn` for `turn_request` messages. When "Ask about this" stores a selection
   via a `workspace_command`, no corresponding `turn_request` is queued, so the stage
   timeout is the next event that calls `start_turn`. At that point the selection may
   still be in `last_selection` but the prompt is built without `ANSWER_INSTRUCTION`.

2. **`_highlighted_passage()` only consulted when `question` is set**: In
   `build_turn_prompt` (line 180), `passage` is derived only when `question is not
   None`. If the selection is present but `learner_question()` returns `None` (because
   the utterance was a statement, or because the timeout-driven turn has no fresh ASR
   text), the passage is silently ignored and `QUESTION_INSTRUCTION` is used.

3. **Plan step not advancing**: The active plan step is determined by the
   `Scenario_Graph` FSM (`FSM_Engine`), not by `TurnPipeline`. When the highlighted
   concept is ahead of the current step, the step label in `state_id` does not match
   the highlighted passage's concept. `ANSWER_INSTRUCTION` already mitigates this for
   direct-answer turns by instructing the LLM to explain the passage regardless of the
   current stage concept.

4. **`QUESTION_INSTRUCTION` always appended**: Before this fix,
   `build_turn_prompt` always appended `QUESTION_INSTRUCTION` as the final section,
   overriding any stage-level instructions to give a direct answer. The conditional
   `# Turn instruction` block already exists in the current code but only triggers
   when both `learner_question()` and `_highlighted_passage()` return non-`None` for
   an Explainer stage — meaning the fix to `prompt_builder.py` is already complete.
   The remaining gap is the missing `start_turn` call after the reactive-mode
   selection is stored.

## Correctness Properties

Property 1: Bug Condition — Direct Answer on Explicit Highlight Question

_For any_ turn payload where `isBugCondition` returns `True` (Explainer Buddy stage,
learner question detected, active highlight selection present), the fixed pipeline
SHALL produce a `spoken_text` that is a plain explanatory sentence of at most 30
words, does not end with a question mark directed at the learner, and addresses the
highlighted passage content.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

Property 2: Preservation — Socratic Behavior on Non-Bug Turns

_For any_ turn payload where `isBugCondition` returns `False` (no explicit question,
no highlight selection, or non-Explainer stage), the fixed pipeline SHALL produce
`QUESTION_INSTRUCTION`-style output identical to the pre-fix behavior, preserving
Socratic question generation and the 5–8 word constraint (Req 18.2).

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6**

## Fix Implementation

### Changes Required

**File**: `runtime/avatar_runtime/llm/prompt_builder.py`

**Status**: The conditional `# Turn instruction` section is **already implemented**
(lines 220–221). `ANSWER_INSTRUCTION`, `QUESTION_INSTRUCTION`, `learner_question()`,
`_highlighted_passage()`, `_is_explainer_context()`, and `_selection_concept()` are
all present. No further changes to this file are needed for the prompt-builder path.

---

**File**: `runtime/avatar_runtime/session/turn.py`

**Function**: `TurnPipeline.handle_message` (line 147) and `TurnPipeline.start_turn`
(line 212)

**Specific Changes**:

1. **Detect direct-answer flag in `start_turn`**: After the speculative-spec
   matching block, derive the flag before the prompt is built:
   ```python
   from ..llm.prompt_builder import (
       _is_explainer_context, learner_question, _highlighted_passage
   )

   ctx = self._compact_context(payload.get("context"))
   _direct_answer = (
       _is_explainer_context(ctx)
       and learner_question(self.transcript, ctx) is not None
       and _highlighted_passage(ctx) is not None
   )
   ```
   Store `_direct_answer` on the `_Turn` dataclass (new boolean field,
   default `False`) so downstream logging can record it.

2. **Reactive-mode turn emit**: In `handle_message`, handle a
   `workspace_command` of type `STORE_SELECTION` (or whichever command the
   Workspace_Bridge uses to push a selection). If the most recent transcript
   entry is a user question (`learner_question()` returns non-`None`) and the
   stored selection is non-empty, synthesize a `turn_request` payload using
   `self._last_payload` as the base and immediately call `self.start_turn`.
   This closes root cause 1.

3. **Wire selection text into prompt via context**: The existing
   `_compact_context` strips unknown keys; ensure `selection`,
   `last_selection`, and `WORLD_EVENT` are preserved in the compact context so
   `_highlighted_passage()` can read them when `build_turn_prompt` is called.
   Audit `_compact_context` (line 250) to verify these keys pass through.

4. **Guard against double-emit**: After the reactive-mode `start_turn` call,
   clear the pending selection from the context so a subsequent stage timeout
   does not re-emit another direct-answer turn for the same selection.

5. **No change to plan-step progression**: `ANSWER_INSTRUCTION` already
   instructs the LLM to explain the highlighted passage regardless of the
   current stage concept, so root cause 3 is mitigated without touching the
   `FSM_Engine`.

---

**File**: `runtime/tests/test_llm.py`

Add tests for the prompt-builder direct-answer path (most are already present;
confirm and extend):

- `test_prompt_answers_learner_question_about_highlighted_passage` ✓ (exists)
- `test_prompt_keeps_question_style_for_an_ordinary_answer` ✓ (exists)
- `test_prompt_does_not_switch_other_apps_to_answer_mode` ✓ (exists)
- **New**: `test_prompt_keeps_question_style_when_no_selection` — explicit question
  present but no selection → `QUESTION_INSTRUCTION`, no passage section.
- **New**: `test_prompt_keeps_question_style_for_non_explainer_stage` — selection
  present and question present, but `stage` not in `EXPLAINER_STAGES` →
  `QUESTION_INSTRUCTION`.

---

**File**: `runtime/tests/test_turn_pipeline.py`

Add tests for the detection logic and preservation of the Socratic path:

- **New**: `test_pipeline_direct_answer_flag_set_on_highlight_question` — build a
  turn payload with an Explainer stage + selection + question transcript entry;
  verify the prompt contains `ANSWER_INSTRUCTION`.
- **New**: `test_pipeline_socratic_flag_preserved_without_highlight` — same stage,
  question, but no selection; verify `QUESTION_INSTRUCTION` appears in the prompt.
- **New**: `test_pipeline_reactive_selection_emits_turn_immediately` — simulate
  `handle_message` with a `STORE_SELECTION` command while a question is in the
  transcript; verify `start_turn` fires without waiting for a stage timeout.
- **New**: `test_pipeline_no_double_emit_after_reactive_turn` — after the reactive
  turn fires, a subsequent `turn_request` with the same context does not re-emit
  another direct-answer turn for the same selection.

## Testing Strategy

### Validation Approach

The testing strategy follows a two-phase approach: first, surface counterexamples
that demonstrate the bug on the unfixed code, then verify the fix works correctly
and preserves existing behavior.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples demonstrating the bug BEFORE implementing the
reactive-mode emit fix. Confirm or refute the root cause analysis. If refuted,
re-hypothesize.

**Test Plan**: Write tests that build turn payloads with `stage=EXPLAIN_CONCEPT`, a
learner question in the transcript, and a highlight selection, then run them against
the unfixed `start_turn` / `handle_message` to observe whether the prompt contains
`ANSWER_INSTRUCTION`. Run the same tests after simulating the timeout path.

**Test Cases**:

1. **Highlight question via `start_turn` directly**: Call `start_turn` with the
   above payload — expect `ANSWER_INSTRUCTION` in the prompt (this passes on the
   current code because `prompt_builder.py` is already fixed).
2. **Reactive-mode `STORE_SELECTION` without subsequent `turn_request`**: Send
   `STORE_SELECTION` then wait 5 s for the stage timeout — expect the tutor to
   use `ANSWER_INSTRUCTION` for the highlight question (will FAIL on unfixed
   `handle_message`).
3. **Question without highlight**: Send a question transcript entry with no
   selection — expect `QUESTION_INSTRUCTION` to be retained.
4. **Statement with highlight**: Send a statement ("I think I understand") with an
   active selection — expect `QUESTION_INSTRUCTION` (preservation).

**Expected Counterexamples**:

- After `STORE_SELECTION`, the timeout-driven turn prompt does not contain
  `ANSWER_INSTRUCTION`.
- Possible causes: `start_turn` is never called until the timeout; at timeout,
  `learner_question()` may return `None` because the ASR transcript entry has
  been cleared; `_highlighted_passage` is not invoked.

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed
pipeline produces a direct-answer prompt.

**Pseudocode:**

```
FOR ALL payload WHERE isBugCondition(payload) DO
  prompt := build_turn_prompt(persona, payload.state_id, ..., context=payload.context)
  ASSERT ANSWER_INSTRUCTION in prompt
  ASSERT QUESTION_INSTRUCTION not in prompt
  ASSERT "# Highlighted passage" in prompt
END FOR
```

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does NOT hold, the fixed
pipeline produces the same prompt structure as the original code.

**Pseudocode:**

```
FOR ALL payload WHERE NOT isBugCondition(payload) DO
  prompt_orig  := build_turn_prompt_original(...)
  prompt_fixed := build_turn_prompt_fixed(...)
  ASSERT QUESTION_INSTRUCTION in prompt_fixed
  ASSERT ANSWER_INSTRUCTION not in prompt_fixed
  ASSERT prompt_orig == prompt_fixed
END FOR
```

**Testing Approach**: Property-based testing is appropriate for preservation checking
because the input space of `(stage, question_text, selection_present)` is large and
edge cases (empty question, whitespace-only selection, non-Explainer stage strings)
are hard to enumerate manually.

**Test Cases**:

1. **Ordinary Socratic turn preservation**: Statement input, Explainer stage, no
   selection → `QUESTION_INSTRUCTION` unchanged.
2. **Non-Explainer app preservation**: Question + selection, non-Explainer context
   (e.g. interviewer) → `QUESTION_INSTRUCTION` unchanged.
3. **Empty selection preservation**: Question present, `selection.text` is empty
   or whitespace → `QUESTION_INSTRUCTION` unchanged.
4. **Property-based**: Generate random `(stage, user_text, has_selection)` triples
   where the stage is NOT in `EXPLAINER_STAGES` or `user_text` is not a question;
   assert `QUESTION_INSTRUCTION` appears and `ANSWER_INSTRUCTION` does not.

### Unit Tests

- Test `learner_question()` returns `None` for statement inputs and returns the
  text for question inputs (regex coverage for `_QUESTION_START` and
  `_REQUEST_ANYWHERE`).
- Test `_highlighted_passage()` returns `None` for empty/missing selections and
  returns the truncated text for valid ones.
- Test `build_turn_prompt` with every combination of (question/no-question) ×
  (selection/no-selection) × (Explainer stage/non-Explainer stage) → 8 cases.
- Test `TurnPipeline.start_turn` sets `direct_answer=True` on the `_Turn` for
  bug-condition payloads.

### Property-Based Tests

- **Fragment invariance**: `build_turn_prompt` output is deterministic for a fixed
  input regardless of how the transcript list is ordered (existing test extended).
- **Preservation across random stages**: For any stage not in `EXPLAINER_STAGES`,
  `build_turn_prompt` always produces `QUESTION_INSTRUCTION` even when a question
  and selection are present.
- **Word-count cap**: For any direct-answer output from `LaneA`, `count_words(
  spoken_text)` ≤ 30 (enforced by existing envelope schema validation; extend
  property test to cover direct-answer prompts specifically).

### Integration Tests

- Test full turn flow with `FakeLlmServer` returning an `ANSWER_INSTRUCTION`-style
  response; verify `clause_started` events contain explanation text, not a question.
- Test that after a direct-answer turn, the next ordinary turn (no question, no
  selection) correctly uses `QUESTION_INSTRUCTION`.
- Test that barge-in during a direct-answer turn behaves identically to barge-in
  during an ordinary Socratic turn (no regression in `turn.py`).
