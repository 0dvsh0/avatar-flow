# Implementation Plan

- [x] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Reactive STORE_SELECTION Ignores Selection on Timeout Turn
  - **CRITICAL**: This test MUST FAIL on unfixed code — failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior — it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples demonstrating that a `STORE_SELECTION` workspace command followed by a stage timeout produces a Socratic prompt rather than `ANSWER_INSTRUCTION`
  - **Scoped PBT Approach**: Scope the property to the concrete failing case: Explainer stage (`EXPLAIN_CONCEPT`) + learner question in transcript + non-empty `selection` in context + turn triggered by stage timeout (no prior `start_turn` call after selection stored)
  - Add tests to `runtime/tests/test_turn_pipeline.py`:
    - `test_pipeline_reactive_selection_emits_turn_immediately` — send a `workspace_command` message with `type="STORE_SELECTION"` and a non-empty selection while a question is in `TurnPipeline.transcript`; assert `start_turn` fires immediately (before any stage timeout) and the resulting prompt contains `ANSWER_INSTRUCTION`
    - `test_pipeline_no_double_emit_after_reactive_turn` — after the reactive turn fires, verify that a subsequent stage-timeout `turn_request` with the same context does not re-emit another direct-answer turn for the same selection (pending selection is cleared)
  - Add tests to `runtime/tests/test_llm.py`:
    - `test_prompt_keeps_question_style_when_no_selection` — explicit question in transcript, Explainer stage, but `context` has no `selection`/`last_selection`/`WORLD_EVENT` → `QUESTION_INSTRUCTION` appears, `ANSWER_INSTRUCTION` absent, no `# Highlighted passage` section
    - `test_prompt_keeps_question_style_for_non_explainer_stage` — selection present and question present in transcript, but `stage` is not in `EXPLAINER_STAGES` (e.g. `"INTRO"`) → `QUESTION_INSTRUCTION` appears, `ANSWER_INSTRUCTION` absent
  - Formal bug condition from design: `_is_explainer_context(ctx) AND learner_question(transcript, ctx) IS NOT None AND _highlighted_passage(ctx) IS NOT None AND turn NOT emitted immediately after selection stored`
  - Expected behavior from design: `spoken_text` is a plain explanatory sentence ≤ 30 words, does not end with `?`, and addresses the highlighted passage
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests that exercise the reactive-mode path FAIL (confirms the bug exists); prompt-builder-only tests may pass because `prompt_builder.py` is already fixed
  - Document counterexamples found (e.g., `handle_message` with `STORE_SELECTION` does not call `start_turn`, so the stage timeout later generates `QUESTION_INSTRUCTION` prompt)
  - Mark task complete when tests are written, run, and failures are documented
  - _Requirements: 1.1, 1.2, 1.3_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Socratic Behavior Unchanged for Non-Bug-Condition Turns
  - **IMPORTANT**: Follow observation-first methodology — run UNFIXED code with non-buggy inputs first, record actual outputs, then write assertions
  - Observe on UNFIXED code:
    - Statement input (`"I think I understand"`) with Explainer stage and no selection → prompt contains `QUESTION_INSTRUCTION`
    - Question input with Explainer stage but no selection → prompt contains `QUESTION_INSTRUCTION`
    - Question input with selection but non-Explainer stage (e.g. `"INTRO"`, any interviewer stage) → prompt contains `QUESTION_INSTRUCTION`
    - Statement input with active selection → prompt contains `QUESTION_INSTRUCTION`
  - Write property-based tests in `runtime/tests/test_turn_pipeline.py`:
    - `test_pipeline_socratic_flag_preserved_without_highlight` — Explainer stage + question in transcript, but no `selection`/`last_selection`/`WORLD_EVENT` in context; verify `QUESTION_INSTRUCTION` appears in prompt and `ANSWER_INSTRUCTION` does not
    - Property-based test: generate random `(stage, user_text, has_selection)` triples where stage is NOT in `EXPLAINER_STAGES` OR `user_text` is not a question pattern; assert `QUESTION_INSTRUCTION` appears and `ANSWER_INSTRUCTION` does not (covers Requirement 3.1 and 3.2)
  - Non-bug-condition cases (where `isBugCondition` is `False`) from design: no explicit question, no highlight selection, or stage not in `EXPLAINER_STAGES`
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: All preservation tests PASS on unfixed code (confirms baseline behavior to preserve)
  - Mark task complete when tests are written, run, and passing on unfixed code
  - _Requirements: 3.1, 3.2, 3.3, 3.5_

- [x] 3. Fix for reactive-mode selection not triggering direct-answer turn

  - [x] 3.1 Audit `_compact_context` to verify selection keys survive compaction
    - Read `TurnPipeline._compact_context` in `runtime/avatar_runtime/session/turn.py` (line 250)
    - Confirm that `selection`, `last_selection`, and `WORLD_EVENT` keys are not stripped by the existing loop (they are not in the special-cased `question_prompts` branch and their values are non-empty dicts, so they should pass through)
    - If any of those keys are dropped, add explicit pass-through entries before the loop
    - The fix is confirmed correct when `_highlighted_passage(compact_context)` returns non-`None` for a context that carries a `selection` dict
    - _Bug_Condition: isBugCondition(payload) — context carries non-empty `selection` dict for an Explainer stage turn_
    - _Expected_Behavior: `_highlighted_passage(compact_ctx)` returns the selection text; it is not silently discarded_
    - _Preservation: compaction of `question_prompts`, `None`, `""`, `[]`, `{}` values is unchanged_
    - _Requirements: 2.1, 2.4_

  - [x] 3.2 Add `STORE_SELECTION` handling to `handle_message` in `turn.py`
    - Import `_is_explainer_context`, `learner_question`, `_highlighted_passage` from `..llm.prompt_builder` at the top of `turn.py`
    - In `TurnPipeline.handle_message` (line 147), add an `elif` branch for `workspace_command` messages with `payload.get("type") == "STORE_SELECTION"`:
      1. Merge the selection into `self._last_payload["context"]` (or store it as `selection` on a pending-context dict if `_last_payload` is `None`)
      2. Derive the compact context via `self._compact_context(updated_context)`
      3. Check: `_is_explainer_context(ctx) and learner_question(self.transcript, ctx) is not None and _highlighted_passage(ctx) is not None`
      4. If the check passes, synthesize a `turn_request` payload (copy `_last_payload`, inject updated context and a fresh `turn_id`) and call `self.start_turn(synthesized_payload)`
      5. Set a `_selection_consumed` flag on the pipeline so the pending selection is not re-used by a subsequent stage-timeout turn
    - _Bug_Condition: `handle_message` receives `workspace_command` with `type="STORE_SELECTION"`, transcript tail is a learner question, context is an Explainer stage_
    - _Expected_Behavior: `start_turn` is called immediately; the resulting prompt contains `ANSWER_INSTRUCTION` and `# Highlighted passage`_
    - _Preservation: `turn_request` and `SET_MOOD` branches are unchanged; non-Explainer contexts are unaffected_
    - _Requirements: 2.1, 2.2, 3.1, 3.2, 3.5_

  - [x] 3.3 Guard against double-emit on subsequent stage timeout
    - After the reactive-mode `start_turn` call in step 3.2, mark the selection as consumed (e.g. set `_selection_consumed = True` and clear `selection` / `last_selection` from the pending context)
    - In `start_turn` (line 212), when `_selection_consumed` is `True`, build the prompt with the standard path so the timeout-driven turn does not re-derive a direct-answer prompt for the same selection
    - Reset `_selection_consumed` to `False` after the guard is applied
    - _Requirements: 2.2, 3.1_

  - [x] 3.4 Add `direct_answer` field to `_Turn` dataclass and set it in `start_turn`
    - Add `direct_answer: bool = False` to the `_Turn` dataclass (line 52 in `turn.py`)
    - After the speculative-spec matching block in `start_turn`, derive the flag:
      ```python
      ctx = self._compact_context(payload.get("context"))
      _direct_answer = (
          _is_explainer_context(ctx)
          and learner_question(self.transcript, ctx) is not None
          and _highlighted_passage(ctx) is not None
      )
      ```
    - Set `turn.direct_answer = _direct_answer` after the `_Turn` is constructed
    - _Requirements: 2.1, 2.3_

  - [x] 3.5 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Reactive STORE_SELECTION Triggers Immediate Direct-Answer Turn
    - **IMPORTANT**: Re-run the SAME tests from task 1 — do NOT write new tests
    - The tests from task 1 encode the expected behavior
    - When these tests pass, they confirm the expected behavior is satisfied:
      - `test_pipeline_reactive_selection_emits_turn_immediately` now passes
      - `test_pipeline_no_double_emit_after_reactive_turn` now passes
      - `test_prompt_keeps_question_style_when_no_selection` continues to pass
      - `test_prompt_keeps_question_style_for_non_explainer_stage` continues to pass
    - Run: `python -m pytest runtime/tests/test_turn_pipeline.py runtime/tests/test_llm.py --run -x`
    - **EXPECTED OUTCOME**: All 4 new tests PASS (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [x] 3.6 Verify preservation tests still pass
    - **Property 2: Preservation** - Socratic Behavior Unchanged for Non-Bug-Condition Turns
    - **IMPORTANT**: Re-run the SAME tests from task 2 — do NOT write new tests
    - Run preservation property tests from step 2
    - **EXPECTED OUTCOME**: All preservation tests PASS (confirms no regressions)
    - Confirm all 946 existing tests continue to pass: `python -m pytest runtime/tests/ apps/ client/ --run`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

- [x] 4. Checkpoint — Ensure all tests pass
  - Run the full test suite: `python -m pytest runtime/tests/ apps/ client/ --run`
  - Confirm 946 pre-existing tests plus the 6 new tests all pass
  - Confirm no CUDA allocations outside `Avatar_Worker` were introduced (grep for `torch.cuda` in files touched by this fix)
  - Confirm `spoken_text` word-count cap (≤ 30 words) is enforced by the existing envelope schema on direct-answer turns
  - Ask the user if any questions arise before closing the spec
