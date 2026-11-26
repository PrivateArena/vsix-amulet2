import { create } from 'zustand';
import type {
  HostMessage,
  McpExposure,
  McpListResult,
  McpOpResult,
  McpOperation,
} from '../../../shared/protocol';
import { actions } from '../apis/actions';

/**
 * The Pi MCP dialog: its visibility, the rows read off the two `mcp.json` files, and the edit in flight.
 *
 * Like the packages store this is a cache of file contents, not chat state — pi has no MCP RPC
 * command, so the rows are what the files said at the moment they were read, and the only claim about
 * the running child is {@link McpListResult.reloadRequired}. Nothing is fetched until the dialog opens
 * (or an edit finishes), and every request carries an id its answer must match: a listing that arrives
 * after a workspace-folder switch describes a different project file and must be dropped, exactly as
 * in `packages-store`.
 *
 * Every operation here is an instant settings-file write — there is no child process to wait on — so
 * `busy` exists to spin one row rather than to cover a long wait, and to keep a late answer from
 * retiring the wrong spinner.
 */
export interface McpState {
  open: boolean;
  /** Last accepted listing, or null until the first answer lands. */
  list: McpListResult | null;
  /** Id of the listing whose answer is still expected, or null when settled. */
  requestId: number | null;
  /**
   * Operation whose result has not arrived yet, addressed by the id this store minted for it.
   * {@link name} is the server that asked (`reload` has none), so only that row spins — a global
   * server and its project override are one row, but two rows of the list can never share a name.
   */
  busy: { opId: number; op: McpOperation; name: string } | null;
  /** Outcome of the last operation, kept until the next one so a failure stays readable. */
  lastOp: McpOpResult | null;

  openDialog: () => void;
  close: () => void;
  /** Ask for the list, always issuing a fresh request so the newest file state wins. */
  refresh: () => void;
  /** Fold in a listing; one that is not the request we are waiting for is dropped. */
  acceptList: (message: Extract<HostMessage, { type: 'mcpServers' }>) => void;
  /** Fold in an operation result and re-read the files it may have changed. */
  acceptOp: (result: McpOpResult) => void;

  /** Toggle one server, or copy its current state into a project override (`inProject`). */
  setEnabled: (name: string, enabled: boolean, inProject: boolean) => void;
  setExposure: (name: string, exposure: McpExposure) => void;
  /** Restart the runtimes so they connect what the `mcp.json` files now say. */
  reload: () => void;
}

/** Ids only ever compare to themselves, so a monotonic counter is enough — for listings and for ops. */
let requestSeq = 0;
let opSeq = 0;

export const useMcpStore = create<McpState>((set, get) => ({
  open: false,
  list: null,
  requestId: null,
  busy: null,
  lastOp: null,

  openDialog: () => {
    // A fresh open is a fresh read: either file may have moved since (an edit in an editor, or pi's
    // own `/mcp` writing to them). The last result and last failure survive the re-read.
    set({ open: true });
    get().refresh();
  },

  close: () => set({ open: false }),

  refresh: () => {
    const requestId = ++requestSeq;
    set({ requestId });
    actions.requestMcpServers(requestId);
  },

  acceptList: (message) => {
    const { requestId } = get();
    if (requestId !== null && message.result.requestId !== requestId) return;
    set({ requestId: null, list: message.result });
  },

  acceptOp: (result) => {
    // One operation at a time, but the answer must still be recognised: a result for an operation this
    // store no longer waits for would clear the spinner of the op that is really still running.
    const { busy } = get();
    if (busy && busy.opId !== result.opId) return;
    set({ busy: null, lastOp: result });
    // The edit wrote to one of the files, so the row that shows it is re-read rather than guessed at.
    get().refresh();
  },

  setEnabled: (name, enabled, inProject) => {
    const opId = ++opSeq;
    set({
      busy: { opId, op: enabled ? 'enable' : 'disable', name },
      lastOp: null,
    });
    actions.setMcpEnabled(opId, name, enabled, inProject);
  },

  setExposure: (name, exposure) => {
    const opId = ++opSeq;
    set({ busy: { opId, op: 'exposure', name }, lastOp: null });
    actions.setMcpExposure(opId, name, exposure);
  },

  reload: () => {
    const opId = ++opSeq;
    set({ busy: { opId, op: 'reload', name: '' }, lastOp: null });
    actions.reloadMcpServers(opId);
  },
}));

export const openMcp = (): void => useMcpStore.getState().openDialog();
