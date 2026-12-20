import type {
  Attachment,
  EnhanceLevel,
  ExtensionUiResponse,
  McpExposure,
  PackageScope,
  ProviderLoginRequest,
  SubagentArtifactKind,
  ThinkingLevel,
} from '../../../shared/protocol';
import { postMessage } from './vscode';

/**
 * Semantic wrappers over the raw host `postMessage` channel.
 *
 * Any component can import `actions` directly instead of receiving a callback
 * prop from `App`. This removes the need to thread `onStop`, `onSelectModel`,
 * `onCompact`, `onNewChat`, etc. down the tree.
 */
export const actions = {
  ready: () => postMessage({ type: 'ready' }),

  // conversation
  sendMessage: (text: string, attachments?: Attachment[]) =>
    postMessage({ type: 'sendMessage', text, attachments }),
  pickFiles: () => postMessage({ type: 'pickFiles' }),
  /**
   * Fetch the bytes behind one image a tool returned, and open it full size. Both are
   * keyed by the path the call named; the host resolves it against the runtime's cwd and
   * types it by the file's own signature.
   */
  loadToolImage: (toolCallId: string, index: number, path: string) =>
    postMessage({ type: 'loadToolImage', toolCallId, index, path }),
  openToolImage: (toolCallId: string, path: string) =>
    postMessage({ type: 'openToolImage', toolCallId, path }),
  /**
   * Open one artifact a subagent run wrote — `transcript`, `runLog` or `report` — in the editor. Addressed by
   * the parent call id and **not** by a path: the host resolves the file from the `details` it read off the
   * wire, so no surface can name a file to open.
   */
  openSubagentArtifact: (toolCallId: string, kind: SubagentArtifactKind) =>
    postMessage({ type: 'openSubagentArtifact', toolCallId, kind }),
  steer: (text: string) => postMessage({ type: 'steer', text }),
  abort: () => postMessage({ type: 'abort' }),
  /**
   * Stop one *command*, as opposed to the turn: the host asks the bridge to signal the process pi spawned for
   * this call, the call comes back failed, and the run (or the subagent that made it) continues.
   *
   * `note` is optional and reaches the model at the head of that result; omitting it is a complete answer,
   * exactly as an empty note on pi-gate's "Abort with reason" still aborts. Works for a nested (subagent) call
   * too, because a nested call really runs a process even though it has no session entry of its own.
   */
  stopToolCall: (toolCallId: string, note?: string) =>
    postMessage({ type: 'stopToolCall', toolCallId, note }),
  /**
   * Stop one running subagent instead of one of its commands: the bridge asks the extension that started the
   * child to end it, the report comes back with the human's note at its head, and the parent's turn continues.
   * Same ack (`toolStopResult`), same note vocabulary, different lever — a subagent has no process to signal.
   */
  stopSubagentCall: (toolCallId: string, note?: string) =>
    postMessage({ type: 'stopSubagentCall', toolCallId, note }),
  compact: () => postMessage({ type: 'compact' }),
  editAndFork: (entryId: string, text: string) =>
    postMessage({ type: 'editAndFork', entryId, text }),
  // context surgery — the three edit operations all address a **tool call id**, the id a card already
  // has; the bridge resolves it to pi's session entries. They change what the *model* re-reads on the
  // next request, never the transcript, the session file or the text handed back to pi. None of them
  // answers a reply message: the result arrives as a `contextEdits` push (the badge list), so a caller
  // marks its row in flight and waits for that list — see `stores/context-surgery-store.ts`.
  /** Stop sending this call's output to the model; the card keeps showing it. */
  omitFromContext: (toolCallId: string) =>
    postMessage({ type: 'omitFromContext', toolCallId }),
  /** Replace the text the model reads for this call, for all future requests. */
  replaceContextContent: (toolCallId: string, content: string) =>
    postMessage({ type: 'replaceContextContent', toolCallId, content }),
  /** Undo an omission or a replacement: the model reads the original again. */
  restoreContextEntry: (toolCallId: string) =>
    postMessage({ type: 'restoreContextEntry', toolCallId }),
  /**
   * Rewind the conversation to one user message: everything after it leaves the context. Same session
   * file, unlike a fork — which is what keeps this a different action from `forkFromMessage`.
   * `occurrence` picks which copy of a repeated text is meant; the host resolves newest when absent.
   */
  revertToMessage: (text: string, occurrence?: 'newest' | number) =>
    postMessage({ type: 'revertToMessage', text, occurrence }),
  /** Go back to the leaf the last successful revert abandoned. */
  undoRevert: () => postMessage({ type: 'undoRevert' }),

  // model / thinking config
  setModel: (provider: string, modelId: string) =>
    postMessage({ type: 'setModel', provider, modelId }),
  requestModels: () => postMessage({ type: 'requestModels' }),
  setThinkingLevel: (level: ThinkingLevel) =>
    postMessage({ type: 'setThinkingLevel', level }),
  /**
   * Drop the level `amulet.thinkingByModel` remembers for the model this chat is on, so the next
   * switch to it lands on pi's own answer again. The host names the model from the runtime.
   */
  forgetThinkingLevel: () => postMessage({ type: 'forgetThinkingLevel' }),
  requestThinkingLevels: () => postMessage({ type: 'requestThinkingLevels' }),
  setAutoCompaction: (enabled: boolean) =>
    postMessage({ type: 'setAutoCompaction', enabled }),
  setExpandThinking: (enabled: boolean) =>
    postMessage({ type: 'setExpandThinking', enabled }),
  setExpandSubagent: (enabled: boolean) =>
    postMessage({ type: 'setExpandSubagent', enabled }),
  setPrivacyMode: (enabled: boolean) =>
    postMessage({ type: 'setPrivacyMode', enabled }),
  setPreserveLineBreaks: (enabled: boolean) =>
    postMessage({ type: 'setPreserveLineBreaks', enabled }),
  setReducedMotion: (enabled: boolean) =>
    postMessage({ type: 'setReducedMotion', enabled }),
  setNotifySticky: (enabled: boolean) =>
    postMessage({ type: 'setNotifySticky', enabled }),
  setNotifyClickToFocus: (enabled: boolean) =>
    postMessage({ type: 'setNotifyClickToFocus', enabled }),

  // sessions
  newChat: () => postMessage({ type: 'newChat' }),
  switchSession: (path: string) => postMessage({ type: 'switchSession', path }),
  deleteSession: (path: string) => postMessage({ type: 'deleteSession', path }),
  deleteAllSessions: () => postMessage({ type: 'deleteAllSessions' }),
  renameSession: (path: string, name: string) =>
    postMessage({ type: 'renameSession', path, name }),
  openSessionInEditor: (path: string) =>
    postMessage({ type: 'openSessionInEditor', path }),
  requestSessions: () => postMessage({ type: 'requestSessions' }),
  requestCommands: () => postMessage({ type: 'requestCommands' }),
  /**
   * Read one prompt template or skill off the host's disk (`promptResource` HostMessage). The
   * caller owns the id and only accepts the answer that carries it, so a file read for a dialog
   * that has moved on cannot paint the next one.
   */
  requestPromptResource: (name: string, requestId: number) =>
    postMessage({ type: 'requestPromptResource', name, requestId }),
  /**
   * Ask for the project's file paths to complete an `@`-mention. The caller owns the id
   * and only accepts the answer that carries it, so a listing that arrives late — after a
   * newer request or a restart that changed the working directory — cannot be applied.
   */
  requestProjectFiles: (requestId: number, force?: boolean) =>
    postMessage({ type: 'requestProjectFiles', requestId, force }),
  /** Ask the host for a fresh `get_session_stats` push (`stats` HostMessage). */
  requestStats: () => postMessage({ type: 'requestStats' }),
  /** Ask the host for a fresh `get_state` push (`state` HostMessage). */
  requestState: () => postMessage({ type: 'requestState' }),
  /**
   * Ask for the loaded session's compaction list (`compactions` HostMessage). The caller owns the
   * id and only accepts the answer that carries it, so a list that lands after a session switch
   * cannot be drawn as the new session's history.
   */
  requestCompactions: (requestId: number) =>
    postMessage({ type: 'requestCompactions', requestId }),
  /** Ask for one boundary's summary text (`compactionDetail` HostMessage), by entry id. */
  requestCompactionDetail: (id: string) =>
    postMessage({ type: 'requestCompactionDetail', id }),
  openForkPicker: () => postMessage({ type: 'openForkPicker' }),
  forkFromMessage: (text: string) =>
    postMessage({ type: 'forkFromMessage', text }),
  openInEditor: () => postMessage({ type: 'openInEditor' }),

  // info menu
  exportChat: () => postMessage({ type: 'exportChat' }),
  restart: () => postMessage({ type: 'restart' }),
  openPiFolder: () => postMessage({ type: 'openPiFolder' }),
  updatePi: () => postMessage({ type: 'updatePi' }),
  openSettings: () => postMessage({ type: 'openSettings' }),
  openExternal: (url: string) => postMessage({ type: 'openExternal', url }),
  copyText: (text: string) => postMessage({ type: 'copyText', text }),

  // pi packages
  /**
   * Ask for the configured pi packages (`packages` HostMessage). The caller owns the id and only
   * accepts the answer that carries it, so a listing that lands after the settings files moved — or
   * after a folder switch changed the project file — cannot be drawn as the other one's.
   */
  requestPackages: (requestId: number) =>
    postMessage({ type: 'requestPackages', requestId }),
  installPackage: (opId: number, source: string, scope: PackageScope) =>
    postMessage({ type: 'installPackage', opId, source, scope }),
  removePackage: (opId: number, source: string, scope: PackageScope) =>
    postMessage({ type: 'removePackage', opId, source, scope }),
  setPackageEnabled: (
    opId: number,
    source: string,
    index: number,
    scope: PackageScope,
    enabled: boolean,
  ) =>
    postMessage({
      type: 'setPackageEnabled',
      opId,
      source,
      index,
      scope,
      enabled,
    }),
  cancelPackageOperation: () => postMessage({ type: 'cancelPackageOperation' }),
  /** Restart the pi runtimes so they load the declarations the settings files now hold. */
  reloadPackages: (opId: number) =>
    postMessage({ type: 'reloadPackages', opId }),
  /**
   * Ask whether any enabled package has an update available (`packageUpdates` HostMessage).
   * {@link force} re-runs the network checks; without it the host answers from a fresh cache.
   */
  requestPackageUpdates: (requestId: number, force?: boolean) =>
    postMessage({ type: 'requestPackageUpdates', requestId, force }),
  /** `pi update --extension <source>` — the row's Update button (scope-free: pi matches identity). */
  updatePackage: (opId: number, source: string) =>
    postMessage({ type: 'updatePackage', opId, source }),
  /** `pi update --extensions` — "Update all" and the topbar icon's right-click. */
  updateAllPackages: (opId: number) =>
    postMessage({ type: 'updateAllPackages', opId }),

  // pi MCP servers
  /**
   * Ask for the configured MCP servers (`mcpServers` HostMessage), on the same request-id rule as
   * {@link requestPackages}: the two `mcp.json` files belong to the runtime's folder, so a listing
   * that lands after a folder switch must not be drawn as the current one's.
   */
  requestMcpServers: (requestId: number) =>
    postMessage({ type: 'requestMcpServers', requestId }),
  /**
   * Enable or disable one server, or copy its current state into a project override
   * ({@link inProject}). The host edits the `mcp.json` that owns the decision; there is no RPC.
   */
  setMcpEnabled: (
    opId: number,
    name: string,
    enabled: boolean,
    inProject: boolean,
  ) => postMessage({ type: 'setMcpEnabled', opId, name, enabled, inProject }),
  /** Change one server's `exposure`, saved to the file that already owns the server. */
  setMcpExposure: (opId: number, name: string, exposure: McpExposure) =>
    postMessage({ type: 'setMcpExposure', opId, name, exposure }),
  /** Restart the pi runtimes so they connect what the `mcp.json` files now say. */
  reloadMcpServers: (opId: number) =>
    postMessage({ type: 'reloadMcpServers', opId }),

  // prompt enhancer
  /**
   * Rewrite {@link text} into a thorough prompt on a throwaway pi child (**Prompt Enhancer**).
   * The caller owns the id and only accepts the activity and the answer that carry it, so a run
   * whose dialog has closed cannot paint the next one.
   */
  enhancePrompt: (requestId: number, level: EnhanceLevel, text: string) =>
    postMessage({ type: 'enhancePrompt', requestId, level, text }),
  /** End the child behind {@link requestId}; the answer arrives as `cancelled`. */
  stopEnhance: (requestId: number) =>
    postMessage({ type: 'stopEnhance', requestId }),

  // provider login / auth.json
  requestAuthStatus: () => postMessage({ type: 'requestAuthStatus' }),
  openAuthFile: () => postMessage({ type: 'openAuthFile' }),
  providerLogin: (request: ProviderLoginRequest) =>
    postMessage({ type: 'providerLogin', request }),

  // dialogs
  extensionUiResponse: (response: ExtensionUiResponse) =>
    postMessage({ type: 'extensionUiResponse', response }),
  /** Report whether this webview really painted the dialog (see `extensionUiShown`). */
  extensionUiShown: (id: string, visible: boolean) =>
    postMessage({ type: 'extensionUiShown', id, visible }),
  /** Report that this webview is holding the dialog behind the one it shows (see `extensionUiQueued`). */
  extensionUiQueued: (id: string) =>
    postMessage({ type: 'extensionUiQueued', id }),
};
