---
inclusion: always
---

# Skeleton and Plugin Contracts

The following contracts define the extension points of the runtime:

- **Perception_Adapter**: converts sensor input into FSM perception inputs.
- **FSM_Engine**: runs the Scenario_Graph state machine.
- **Memory_Store**: exposes `getDueConcepts`, `recordMasteryOutcome`, `retrieveEpisodicTopK` and `commitSessionSummary`.
- **Workspace_Bridge**: carries the five Workspace_Command types between the runtime and the workspace.
- **App_Plugin**: the contract each app implements to plug into the Client_Shell.

Validation rules:

- Every LLM output and every Channel_Message is validated by a strict Zod schema.
- The Envelope_Schema and the Channel_Message schema reject unknown keys.
