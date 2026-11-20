# Bugfix Requirements Document

## Introduction

The Explainer Buddy tutor always replies with a Socratic follow-up question, even when the learner explicitly asks a direct question about highlighted PDF text. Three compounding causes produce this behavior: (1) `OUTPUT_INSTRUCTIONS` in `prompt_builder.py` forces every `spoken_text` to be a 5–8 word question or follow-up, leaving no path for a direct explanation; (2) the active plan step is still the prerequisite concept rather than the highlighted concept, so the selection is never treated as the focus topic; (3) in reactive mode, "Ask about this" only stores selection context without emitting a turn, so the normal stage timeout fires next and produces another Socratic question. The fix must add a direct-answer path exclusively for turns where the learner explicitly asks about highlighted text, without affecting normal Socratic behavior on all other turns.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the learner asks an explicit question about highlighted PDF text (e.g., "Can you explain the highlighted text about multi-head attention in simple terms?") THEN the system replies with a Socratic follow-up question instead of a direct answer.

1.2 WHEN a learner selection is captured in reactive mode via "Ask about this" THEN the system stores the selection context but does not emit a turn, so the next stage timeout fires and produces a Socratic question unrelated to the selection.

1.3 WHEN `OUTPUT_INSTRUCTIONS` are applied to any turn that carries a learner question about highlighted text THEN the system enforces the 5–8 word question constraint and discards the direct-answer format.

1.4 WHEN the active plan step is the prerequisite concept and not the highlighted concept THEN the system does not treat the highlighted selection as the focus topic for the current turn.

### Expected Behavior (Correct)

2.1 WHEN the learner asks an explicit question about highlighted PDF text THEN the system SHALL produce a direct explanation of the highlighted content instead of a Socratic question.

2.2 WHEN a learner selection is captured in reactive mode via "Ask about this" and the learner's ASR input is an explicit question THEN the system SHALL emit a turn immediately using the selection as the focus topic and reply with a direct answer.

2.3 WHEN a turn is classified as a direct-answer turn (learner question + active highlight selection) THEN `OUTPUT_INSTRUCTIONS` SHALL permit a plain explanatory `spoken_text` of up to 30 words rather than enforcing the 5–8 word question constraint.

2.4 WHEN a direct-answer turn is processed THEN the system SHALL use the highlighted text as the focus topic regardless of which plan step is currently active.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the learner does not ask an explicit question and no highlight selection is active THEN the system SHALL CONTINUE TO apply normal Socratic question behavior and enforce the 5–8 word question constraint.

3.2 WHEN the learner makes a statement or provides an answer (non-question input) even with a highlight selection active THEN the system SHALL CONTINUE TO respond with a Socratic follow-up question.

3.3 WHEN any turn is processed THEN the system SHALL CONTINUE TO respect the MAX_TURN_WORDS cap in `lane_a.py` and the 30-word `spoken_text` limit from the latency rules.

3.4 WHEN CUDA memory is allocated during any turn THEN only the Avatar_Worker SHALL CONTINUE TO allocate CUDA memory; no other component SHALL allocate CUDA memory.

3.5 WHEN normal Socratic turns are processed THEN the existing plan-step progression logic SHALL CONTINUE TO function without modification (Req 18.2 preserved).

3.6 WHEN the existing test suite is run THEN all 946 existing tests (app 386, client 105, runtime 455) SHALL CONTINUE TO pass.
