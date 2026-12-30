import { useEffect, useState } from 'react';
import type { HostMessage } from '../../shared/protocol';
import { actions } from './apis/actions';
import { onHostMessage } from './apis/vscode';
import { composer } from './stores/composer-store';
import { confirm } from './stores/confirm-store';
import { contextSurgery } from './stores/context-surgery-store';
import { toolStop } from './stores/tool-stop-store';
import { projectFiles } from './stores/project-files-store';
import { useCompactionHistoryStore } from './stores/compaction-history-store';
import { useContextSurgeryStore } from './stores/context-surgery-store';
import { usePackagesStore } from './stores/packages-store';
import { useMcpStore } from './stores/mcp-store';
import { usePromptDialogStore } from './stores/prompt-dialog-store';
import { useEnhanceStore } from './stores/enhance-store';
import { applyPrivacyConfig } from './stores/privacy-store';
import { applyLineBreakConfig } from './stores/line-breaks-store';
import { applySubagentExpandConfig } from './stores/subagent-expand-store';
import { applyThinkingMemoryConfig } from './stores/thinking-memory-store';
import { applyNotifyConfig } from './stores/notify-store';
import { applyReducedMotionConfig } from './stores/reduced-motion-store';
import { useSessionInfoStore } from './stores/session-info-store';
import { useChatDispatch, useChatState } from './contexts/chat-context';
import { useUnclaimedEscapeKey } from './hooks/use-escape-key';
import { escapeOwnerOf } from './utils/composer-escape';
import { ChatScreen } from './screens/session-screen';
import { SplashScreen } from './screens/splash-screen';

interface ForkMode {
  entryId: string;
  text: string;
}

/** Handlers for host messages that drive local view state rather than the store. */
type ViewMessageHandlers = {
  [K in HostMessage['type']]?: (
    message: Extract<HostMessage, { type: K }>,
  ) => void;
};

export function Shell() {
  const state = useChatState();
  const dispatch = useChatDispatch();
  const [forkMode, setForkMode] = useState<ForkMode | null>(null);

  useEffect(() => {
    // A few host messages steer view-local UI (focus, drafts, fork mode,
    // attachments); route those here and let everything else fall through to
    // the store so there's a single reducer path for chat state.
    // Draft edits go through the composer store — the textarea's value lives in
    // the composer, which isn't mounted yet while the splash screen is up.
    const handlers: ViewMessageHandlers = {
      focusInput: () => composer.focus(),
      insertText: (message) => {
        composer.insertText(message.text);
        composer.focus();
      },
      enterForkMode: (message) => {
        setForkMode({ entryId: message.entryId, text: message.text });
        composer.setText(message.text);
        composer.focus();
      },
      pickedFiles: (message) =>
        dispatch({ type: 'addPendingAttachments', attachments: message.files }),
      projectFiles: (message) => projectFiles.accept(message.result),
      // Compaction lists and summaries are on demand, so they never enter the transcript.
      compactions: (message) =>
        useCompactionHistoryStore.getState().acceptList(message),
      compactionDetail: (message) =>
        useCompactionHistoryStore
          .getState()
          .acceptDetail(message.id, message.detail),
      // Packages come from settings files, not the wire, so they live with the dialog too.
      packages: (message) => usePackagesStore.getState().acceptList(message),
      packageOpResult: (message) =>
        usePackagesStore.getState().acceptOp(message.result),
      packageUpdates: (message) =>
        usePackagesStore.getState().acceptUpdates(message.result),
      // MCP servers come off the two mcp.json files, not off the wire, so they live with the dialog too.
      mcpServers: (message) => useMcpStore.getState().acceptList(message),
      mcpOpResult: (message) => useMcpStore.getState().acceptOp(message.result),
      // A prompt body is read off disk for one dialog, so it never enters chat state.
      promptResource: (message) =>
        usePromptDialogStore.getState().acceptResource(message),
      // The enhancer's throwaway child streams to the dialog that clicked, never into the transcript.
      enhanceProgress: (message) =>
        useEnhanceStore.getState().acceptProgress(message),
      enhanceResult: (message) =>
        useEnhanceStore.getState().acceptResult(message),
      // An edit list is both a badge update (the reducer) and the proof that any operation this panel
      // asked for has landed — which is what releases a card's in-flight mark. The host pushes it after
      // every history snapshot and after every op, so no timer has to guess.
      contextEdits: (message) => {
        contextSurgery.clearInFlight();
        dispatch({ type: 'host', message });
      },
      // The bridge's answer to a Stop button, which is the only thing that retires a card's "Stopping…": the
      // call itself settles in milliseconds, or it does not settle and the refusal has to stay on the card.
      toolStopResult: (message) =>
        toolStop.settle(
          message.toolCallId,
          message.ok
            ? undefined
            : {
                kind: message.kind,
                error: message.error ?? 'the bridge refused.',
              },
        ),
      // The transcript row is the host's `notice`; this is only the panel's way back, and only while the
      // offer is live — a refused revert leaves nothing to undo.
      revertResult: (message) => {
        contextSurgery.setUndoRevert(message.result.ok ? message.result : null);
        dispatch({ type: 'host', message });
      },
      // `config` carries store flags (expandThinking, the censoring rules, the line-break and alert
      // preferences, the per-model thinking memory) and they are all rendering state rather than chat
      // state: none of them ever enters the transcript, only its painting — or, for Reduced motion, how
      // often that painting is asked for at all, which is decided by the host bridge and mirrored here.
      config: (message) => {
        applyPrivacyConfig(message.config);
        applySubagentExpandConfig(message.config);
        applyLineBreakConfig(message.config);
        applyNotifyConfig(message.config);
        applyReducedMotionConfig(message.config);
        applyThinkingMemoryConfig(message.config);
        dispatch({ type: 'host', message });
      },
    };

    const off = onHostMessage((message: HostMessage) => {
      const handler = handlers[message.type] as
        ((m: HostMessage) => void) | undefined;
      if (handler) handler(message);
      else dispatch({ type: 'host', message });
    });
    actions.ready();
    return off;
  }, []);

  // Escape aborts a run only when nothing else wanted the key. Which surfaces that is used to be this
  // list's job, and the list was always one dialog behind: a flyout, a confirm, the reason form or the
  // context editor was open, Escape closed it — and stopped the turn as a side effect. Now each of those
  // claims the key itself (`hooks/use-escape-key`), and what is left here is the belt: the dialogs whose
  // state this shell can already see, kept because an answer that is also a denial (`pendingUi`) deserves
  // to be spelled out where the abort lives.
  const sessionInfoOpen = useSessionInfoStore((s) => s.open);
  const compactionOpen = useCompactionHistoryStore((s) => s.openId !== null);
  const packagesOpen = usePackagesStore((s) => s.open);
  const mcpOpen = useMcpStore((s) => s.open);
  const promptOpen = usePromptDialogStore((s) => s.target !== null);
  const enhanceOpen = useEnhanceStore((s) => s.run !== null);
  useUnclaimedEscapeKey(
    () => {
      // A draft in progress outranks the run (`utils/composer-escape`): the second prompt typed while
      // the agent works is the text a stray Escape must not delete, together with the turn it was
      // written for. Read live rather than from a subscription — the draft belongs to the composer's
      // own state, and publishing it per keystroke would re-render the panel to answer one key.
      if (
        escapeOwnerOf({
          streaming: state.streaming,
          draft: composer.draft(),
        }) !== 'run'
      )
        return;
      // Esc ends a turn too easily — one stray keystroke discards a nearly-finished subagent call —
      // so the key asks first while the Stop button stays instant: a click on a button labelled
      // Stop is already the confirmation. The dialog claims its own Escape (`useEscapeKey` capture),
      // so a second Esc cancels the question rather than stacking another one.
      void confirm({
        title: 'Stop this run?',
        message:
          'Escape would stop the current turn. Stop aborts it; Cancel keeps the agent working.',
        confirmLabel: 'Stop',
        confirmVariant: 'error',
      }).then((ok) => {
        if (ok) actions.abort();
      });
    },
    state.streaming &&
      state.pendingUi.length === 0 &&
      !sessionInfoOpen &&
      !compactionOpen &&
      !packagesOpen &&
      !mcpOpen &&
      !promptOpen &&
      !enhanceOpen,
  );

  // The revert this panel may still take back. The host owns the truth (`ChatState.lastRevert`, cleared
  // at `agent_settled`); this copy only exists to render the way back, and it expires as soon as a run
  // starts — undoing a rewind after the conversation moved on would strand what the user has written.
  const undoRevert = useContextSurgeryStore((s) => s.undoRevert);
  useEffect(() => {
    if (state.streaming && undoRevert) contextSurgery.setUndoRevert(null);
  }, [state.streaming, undoRevert]);

  // A different session is a different conversation: an undo offer, or a card waiting on an operation,
  // cannot survive the move. The host stops offering it on its side (`lastRevert` is cleared on switch and
  // on new chat); this is the panel forgetting the same thing at the same moment.
  const sessionId = state.session?.sessionId;
  useEffect(() => {
    contextSurgery.clearAll();
    // A stop asked of the previous child can never be answered by this one, and a card that still reads
    // "Stopping…" across a session switch is a claim about a process that is gone.
    toolStop.clearAll();
    // A prompt dialog is bound to one draft of one session: after a switch, an Insert would paste
    // the previous session's file into a draft whose offsets no longer describe the invocation.
    usePromptDialogStore.getState().close();
    // Same binding for an enhancement: it rewrites *the draft that was there at the click*, and a
    // rewrite nobody can Insert anywhere is a child worth stopping (close aborts a running one).
    useEnhanceStore.getState().close();
  }, [sessionId]);

  // Same reason for a restart: the composer unmounts into the splash screen, so the form would be
  // editing a draft that is about to be torn down.
  useEffect(() => {
    if (state.status.phase !== 'ready') {
      usePromptDialogStore.getState().close();
      useEnhanceStore.getState().close();
    }
  }, [state.status.phase]);

  // Stay on the splash until the runtime is actually up. The runtime reports
  // `stopped` before `start()` runs (its initial status), so treating anything
  // other than `starting` as "ready" would flash the empty chat screen during
  // `stopped` before the splash. `starting` and `stopped` are both "coming up"
  // states; only `error` falls through so its (actionable) chat UI stays reachable.
  const phase = state.status.phase;
  if (phase === 'starting' || phase === 'stopped') {
    return <SplashScreen />;
  }

  return (
    <div className="shell">
      <ChatScreen />

      {undoRevert && (
        <div className="gh-fork">
          <span>
            {`Conversation rewound — ${undoRevert.abandonedCount} later ${
              undoRevert.abandonedCount === 1 ? 'entry is' : 'entries are'
            } out of the context.`}
          </span>
          <button
            className="ext-link"
            id="undo-revert"
            onClick={() => {
              contextSurgery.setUndoRevert(null);
              actions.undoRevert();
            }}>
            Undo revert
          </button>
          <button
            className="ext-link"
            id="undo-revert-keep"
            onClick={() => contextSurgery.setUndoRevert(null)}>
            Keep it this way
          </button>
        </div>
      )}
      {forkMode && (
        <div className="gh-fork">
          <span>
            ⑂ Editing a previous message — sending will fork the conversation.
          </span>
          <button
            className="ext-link"
            id="fork-cancel"
            onClick={() => {
              setForkMode(null);
              composer.setText('');
            }}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
