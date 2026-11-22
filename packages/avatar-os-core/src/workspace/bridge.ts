import type { PlaybackEvent } from "../schemas/channel.js";
import {
  validateWorkspaceCommand,
  type SetMood,
  type WorkspaceCommand,
  type WorkspaceCommandType,
} from "../schemas/workspace.js";

export interface WorkspaceAck {
  command_id?: string;
  status: "applied" | "rejected";
  code?: string;
  path?: string;
}

export type HandlerResult = { ok: true } | { ok: false; code: string };
export type Handler<T> = (cmd: T) => Promise<HandlerResult>;
export type HandlerMap = Partial<{
  [K in WorkspaceCommandType]: Handler<Extract<WorkspaceCommand, { type: K }>>;
}>;

export interface WorkspaceBridge {
  registerHandlers(h: HandlerMap): void;
  /** Validates and dispatches (or defers) a command. Acks go through the ack sink. */
  submit(raw: unknown, turnId: string | null): void;
  /** Releases or expires pending `sync_clause_index` commands. */
  onPlayback(ev: PlaybackEvent): void;
  /** Discards pending commands of a turn interrupted by an FSM transition. */
  interruptTurn(turnId: string): void;
}

export interface WorkspaceBridgeDeps {
  now: () => number;
  ack: (a: WorkspaceAck) => void;
  forwardMood: (c: SetMood) => void;
  /** Handler timeout in milliseconds. Default 2,000. */
  timeoutMs?: number;
}

export const DEFAULT_HANDLER_TIMEOUT_MS = 2000;

interface TurnState {
  pending: WorkspaceCommand[];
  maxStartedClause: number;
  ended: boolean;
}

export function createWorkspaceBridge(deps: WorkspaceBridgeDeps): WorkspaceBridge {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
  let handlers: HandlerMap = {};
  const turns = new Map<string, TurnState>();
  /** Every command_id accepted for dispatch or deferral in this Session. */
  const seen = new Set<string>();
  const acked = new Map<string, WorkspaceAck>();

  function turnState(turnId: string): TurnState {
    let t = turns.get(turnId);
    if (t === undefined) {
      t = { pending: [], maxStartedClause: -1, ended: false };
      turns.set(turnId, t);
    }
    return t;
  }

  function sendAck(a: WorkspaceAck): void {
    if (a.command_id !== undefined) acked.set(a.command_id, a);
    deps.ack(a);
  }

  function reject(commandId: string, code: string): void {
    sendAck({ command_id: commandId, status: "rejected", code });
  }

  function dispatch(cmd: WorkspaceCommand): void {
    if (cmd.type === "SET_MOOD") {
      try {
        deps.forwardMood(cmd);
      } catch {
        reject(cmd.command_id, "HANDLER_ERROR");
      }
      return;
    }
    const handler = handlers[cmd.type] as Handler<WorkspaceCommand> | undefined;
    if (handler === undefined) {
      reject(cmd.command_id, "UNSUPPORTED");
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (a: WorkspaceAck): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      sendAck(a);
    };
    timer = setTimeout(() => {
      finish({ command_id: cmd.command_id, status: "rejected", code: "TIMEOUT" });
    }, timeoutMs);

    let result: Promise<HandlerResult>;
    try {
      result = Promise.resolve(handler(cmd));
    } catch {
      finish({ command_id: cmd.command_id, status: "rejected", code: "HANDLER_ERROR" });
      return;
    }
    result.then(
      (r) => {
        if (r !== null && typeof r === "object" && r.ok === true) {
          finish({ command_id: cmd.command_id, status: "applied" });
        } else if (r !== null && typeof r === "object" && r.ok === false && typeof r.code === "string" && r.code !== "") {
          finish({ command_id: cmd.command_id, status: "rejected", code: r.code });
        } else {
          finish({ command_id: cmd.command_id, status: "rejected", code: "HANDLER_ERROR" });
        }
      },
      () => finish({ command_id: cmd.command_id, status: "rejected", code: "HANDLER_ERROR" }),
    );
  }

  return {
    registerHandlers(h) {
      handlers = { ...handlers, ...h };
    },

    submit(raw, turnId) {
      const v = validateWorkspaceCommand(raw);
      if (!v.ok) {
        const ack: WorkspaceAck = { status: "rejected", code: "INVALID", path: v.path };
        if (v.command_id !== undefined) ack.command_id = v.command_id;
        deps.ack(ack);
        return;
      }
      const cmd = v.value;

      if (seen.has(cmd.command_id)) {
        const prior = acked.get(cmd.command_id);
        if (prior !== undefined) deps.ack({ ...prior });
        return;
      }
      seen.add(cmd.command_id);

      if (cmd.sync_clause_index === undefined || turnId === null) {
        dispatch(cmd);
        return;
      }

      const t = turnState(turnId);
      if (t.ended) {
        reject(cmd.command_id, "SYNC_EXPIRED");
        return;
      }
      if (t.maxStartedClause >= cmd.sync_clause_index) {
        dispatch(cmd);
        return;
      }
      t.pending.push(cmd);
    },

    onPlayback(ev) {
      const t = turnState(ev.turn_id);
      if (ev.kind === "clause_started") {
        if (t.ended) return;
        t.maxStartedClause = Math.max(t.maxStartedClause, ev.clause_index);
        const release: WorkspaceCommand[] = [];
        const keep: WorkspaceCommand[] = [];
        for (const c of t.pending) {
          (c.sync_clause_index === ev.clause_index ? release : keep).push(c);
        }
        t.pending = keep;
        for (const c of release) dispatch(c);
        return;
      }
      const code = ev.kind === "interrupted" ? "INTERRUPTED" : "SYNC_EXPIRED";
      const drop = t.pending;
      t.pending = [];
      t.ended = true;
      for (const c of drop) reject(c.command_id, code);
    },

    interruptTurn(turnId) {
      const t = turnState(turnId);
      const drop = t.pending;
      t.pending = [];
      for (const c of drop) reject(c.command_id, "INTERRUPTED");
    },
  };
}
