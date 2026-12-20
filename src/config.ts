import * as os from 'node:os';
import * as vscode from 'vscode';
import {
  builtinPrivacyRules,
  compilePrivacyRules,
  describePrivacyIssue,
  type PrivacyRule,
} from '../shared/privacy';
import type {
  ThinkingLevel,
  ThinkingLevelSetting,
  ThinkingMemory,
  WebviewConfig,
} from '../shared/protocol';
import {
  parseThinkingMemory,
  withThinkingLevel,
  withoutThinkingLevel,
} from '../shared/thinking-memory';

export interface PiConfig {
  binaryPath: string;
  agentDir: string;
  defaultModel: string;
  /**
   * The last model explicitly picked in chat, in pi's `provider/modelId` form.
   * It is used for a fresh session and falls back to `defaultModel` or pi when empty.
   * Picking a model writes it globally without restarting the child.
   */
  lastModel: string;
  /** `disabled` (default) leaves the runtime's thinking level untouched. */
  thinkingLevel: ThinkingLevelSetting;
  autoCompact: boolean;
  autoRetry: boolean;
  /** Webview-only: render new reasoning blocks expanded. */
  expandThinking: boolean;
  /**
   * Webview-only: a subagent card stays open after its child finishes, and the child's thoughts stay readable
   * inside it (menu: "Uncollapse subagents"). False folds it, which is how a run that delegated a lot reads.
   */
  expandSubagent: boolean;
  /**
   * Webview-only: a single newline in a message paints as a line break (menu: "Line
   * breaks"). False is the strict Markdown reading, where a soft newline is whitespace.
   */
  preserveLineBreaks: boolean;
  /** Webview-only: censor configured text in the chat view (menu: "Privacy mode"). */
  privacyMode: boolean;
  /** Webview-only: the censoring rules, applied after the built-ins. */
  privacyRules: PrivacyRule[];
  /**
   * The thinking level remembered for one model, keyed by `provider/modelId`
   * (`amulet.thinkingByModel`, menu: the **Thinking level** picker). Read at the moment a level is
   * chosen, so it is never a restart key: nothing about the spawn changes.
   */
  thinkingByModel: ThinkingMemory;
  /**
   * Load the context-surgery bridge into the child (`pi -e`), which is what makes Omit / Edit context
   * content / Revert possible at all. Spawn-time, so it is a restart key.
   */
  contextEditing: boolean;
  extraArgs: string[];
}

const SECTION = 'amulet';

/**
 * The pre-rebrand namespace (this extension shipped as `Pintra` up to 1.0.14). Renaming the
 * extension id (`publisher.name`) makes VS Code treat the build as a different extension, so there is
 * no settings migration to run — instead {@link readConfig} keeps reading the old keys as a fallback.
 * Read-only on purpose: every write path (the thinking-level toggle, the Settings editor) targets
 * {@link SECTION}.
 */
const LEGACY_SECTION = 'pintra';

/** Whether the user set {@link key} themselves, as opposed to it coming from the declared default. */
function isExplicitlySet(
  cfg: vscode.WorkspaceConfiguration,
  key: string,
): boolean {
  const s = cfg.inspect(key);
  return [s?.globalValue, s?.workspaceValue, s?.workspaceFolderValue].some(
    (v) => v !== undefined,
  );
}

export function readConfig(): PiConfig {
  const cfg = vscode.workspace.getConfiguration(SECTION);
  const legacy = vscode.workspace.getConfiguration(LEGACY_SECTION);
  /** `amulet.<key>` when the user set it, else the inherited `pintra.<key>`, else {@link fallback}. */
  const get = <T>(key: string, fallback: T): T => {
    if (isExplicitlySet(cfg, key)) return cfg.get<T>(key) as T;
    if (isExplicitlySet(legacy, key)) return legacy.get<T>(key) as T;
    return fallback;
  };
  return {
    binaryPath: get<string>('binaryPath', 'pi').trim() || 'pi',
    agentDir: get<string>('agentDir', '').trim(),
    defaultModel: get<string>('defaultModel', '').trim(),
    lastModel: get<string>('lastModel', '').trim(),
    thinkingLevel: get<ThinkingLevelSetting>('thinkingLevel', 'disabled'),
    autoCompact: get<boolean>('autoCompact', true),
    autoRetry: get<boolean>('autoRetry', true),
    expandThinking: get<boolean>('expandThinking', false),
    expandSubagent: get<boolean>('expandSubagent', false),
    preserveLineBreaks: get<boolean>('preserveLineBreaks', true),
    privacyMode: get<boolean>('privacyMode', false),
    privacyRules: get<PrivacyRule[]>('privacyRules', []),
    // Junk entries (a misspelt level, a hand-typed empty key) are dropped here rather than reaching
    // the child: a typo in a hand-edited map must not decide what the model runs on.
    thinkingByModel: parseThinkingMemory(get<unknown>('thinkingByModel', {})),
    contextEditing: get<boolean>('contextEditing', true),
    extraArgs: get<string[]>('extraArgs', []),
  };
}

/**
 * When Amulet is allowed to interrupt the user. Separate from {@link PiConfig} because none of it is
 * about the child process: it is read at delivery time, so a change takes effect on the next alert.
 */
export interface NotifySettings {
  /** Announce a run that finished writing its report. */
  onTurnDone: boolean;
  /** Announce a pi extension dialog parked waiting for an answer. */
  onApproval: boolean;
  /** Also reach the OS notification centre while this window is not focused. */
  system: boolean;
  /**
   * Keep the banner for an unanswered dialog on screen until it is dismissed. Off, that alert is an
   * ordinary expiring one — the default, because the freedesktop convention is that a `critical`
   * notification is never timed out, which reads as a notification that will not go away. The status-bar
   * counter is the record either way; a banner that expires costs nothing.
   */
  sticky: boolean;
  /**
   * Offer a click action on a system notification so clicking it raises this VS Code window (X11 +
   * `xdotool`). Needs a child that lives until the banner is gone, so it is only offered for an alert
   * that expires — a pinned (`critical`) banner carries no action.
   */
  clickToFocus: boolean;
}

export function notifySettings(): NotifySettings {
  // No {@link LEGACY_SECTION} fallback here: these keys shipped after the rename, and the declared
  // defaults in the manifest are their only other source. One lookup for all five switches.
  const cfg = vscode.workspace.getConfiguration(SECTION);
  return {
    onTurnDone: cfg.get<boolean>('notifyOnTurnDone', true),
    onApproval: cfg.get<boolean>('notifyOnApproval', true),
    system: cfg.get<boolean>('notifySystem', true),
    sticky: cfg.get<boolean>('notifySticky', false),
    clickToFocus: cfg.get<boolean>('notifyClickToFocus', true),
  };
}

/**
 * How the bridge forwards a running stream. Separate from {@link PiConfig} for the same reason as
 * {@link NotifySettings}: none of it is about the child process, which streams every token either way,
 * so it is read when events are forwarded rather than when the child is built.
 */
export interface StreamSettings {
  /**
   * Menu: **Reduced motion**. Fold consecutive deltas of one reply together and hand them to the
   * webview on a fixed cadence, instead of forwarding every token as a message of its own. The events
   * stay the same ones, in the same order, and `message_end` is still the runtime's own payload.
   */
  reducedMotion: boolean;
}

export function streamSettings(): StreamSettings {
  // No {@link LEGACY_SECTION} twin: this key shipped after the rename, so the declared default in the
  // manifest is its only other source.
  const cfg = vscode.workspace.getConfiguration(SECTION);
  return { reducedMotion: cfg.get<boolean>('reducedMotion', false) };
}

/**
 * What **Amulet: Generate Commit Message** asks for. Separate from {@link PiConfig} for the same reason
 * as {@link NotifySettings}: none of it describes the long-lived child. A generation runs on a throwaway
 * `pi --print` child that is started per click (see `src/runtime/pi-oneshot.ts`), so every one of these
 * keys is read at click time and none of them is a restart key.
 */
export interface CommitSettings {
  /** `amulet.commitModel`; empty means "whatever the chat is on". */
  model: string;
  /** `amulet.commitThinkingLevel`; `inherit` copies the live session's level. */
  thinking: string;
  /** `amulet.commitInstructions`; appended to the built-in prompt. */
  instructions: string;
  /** `amulet.commitLoadExtensions`; let the one-shot child load the user's pi packages. */
  loadExtensions: boolean;
}

export function commitSettings(): CommitSettings {
  const cfg = vscode.workspace.getConfiguration(SECTION);
  return {
    model: cfg.get<string>('commitModel', '').trim(),
    thinking: (cfg.get<string>('commitThinkingLevel', 'low') || 'low').trim(),
    instructions: cfg.get<string>('commitInstructions', '').trim(),
    loadExtensions: cfg.get<boolean>('commitLoadExtensions', false),
  };
}

/**
 * What the **Prompt Enhancer** asks for. Same route as {@link CommitSettings}: a rewrite runs on a
 * throwaway pi child started per click (`src/enhance/enhance-runner.ts`), so every key is read at
 * click time and none of them is a restart key. Level 2 differs from the commit call in one way
 * only: the child gets a read-only file toolset, so it can ground the rewrite in real paths.
 */
export interface EnhanceSettings {
  /** `amulet.enhanceModel`; empty means "whatever the chat is on". */
  model: string;
  /** `amulet.enhanceThinkingLevel`; `inherit` copies the live session's level. */
  thinking: string;
  /** `amulet.enhanceInstructions`; appended to the built-in rewrite prompt. */
  instructions: string;
  /** `amulet.enhanceLoadExtensions`; let the one-shot child load the user's pi packages. */
  loadExtensions: boolean;
}

export function enhanceSettings(): EnhanceSettings {
  const cfg = vscode.workspace.getConfiguration(SECTION);
  return {
    model: cfg.get<string>('enhanceModel', '').trim(),
    thinking: (cfg.get<string>('enhanceThinkingLevel', 'low') || 'low').trim(),
    instructions: cfg.get<string>('enhanceInstructions', '').trim(),
    loadExtensions: cfg.get<boolean>('enhanceLoadExtensions', false),
  };
}

/**
 * The user name the built-in privacy rule censors. `os.userInfo()` is the only portable source (a
 * Windows service can have neither `USER` nor `LOGNAME`), and a machine that cannot say who is
 * running gets no built-in rule rather than a crash at activation.
 *
 * Remembered for the life of the extension host: the call can go through NSS or LDAP, and the
 * settings are read again on every connect, every attached surface and every toggle echo.
 */
let cachedUserName: string | undefined;

function currentUserName(): string {
  if (cachedUserName === undefined) {
    try {
      cachedUserName = os.userInfo().username ?? '';
    } catch {
      cachedUserName = process.env.USER ?? process.env.USERNAME ?? '';
    }
  }
  return cachedUserName;
}

/** Compiled privacy payload, reused while the declared rules are the same list. */
interface PrivacyPayload {
  declared: string;
  rules: PrivacyRule[];
  issues: string[];
}

let cachedPrivacy: PrivacyPayload | undefined;

function privacyPayload(declaredRules: PrivacyRule[]): PrivacyPayload {
  const declared = JSON.stringify(declaredRules ?? []);
  if (cachedPrivacy?.declared === declared) return cachedPrivacy;
  // Compiled here so a broken rule is named in the host log rather than vanishing inside the webview.
  const { rules, issues } = compilePrivacyRules([
    ...builtinPrivacyRules(currentUserName()),
    ...declaredRules,
  ]);
  cachedPrivacy = {
    declared,
    rules: rules.map((rule) => rule.source),
    issues: issues.map(describePrivacyIssue),
  };
  return cachedPrivacy;
}

/** The subset of settings the webview renders. */
export function webviewConfig(): WebviewConfig {
  const {
    expandThinking,
    expandSubagent,
    privacyMode,
    privacyRules,
    preserveLineBreaks,
    thinkingByModel,
  } = readConfig();
  const { rules, issues } = privacyPayload(privacyRules);
  return {
    expandThinking,
    expandSubagent,
    privacyMode,
    preserveLineBreaks,
    reducedMotion: streamSettings().reducedMotion,
    // The one notify switch the webview renders, and only to show its own menu checkmark: the tier of an
    // alert is decided host-side from {@link notifySettings} at delivery time, so this echo is a mirror of
    // a value the child process has no opinion about — which is why it stays out of `readConfig()`.
    notifySticky: notifySettings().sticky,
    notifyClickToFocus: notifySettings().clickToFocus,
    privacyRules: rules,
    privacyRuleIssues: issues,
    thinkingByModel,
  };
}

/** Config key behind the webview's "Uncollapse thinking" toggle. */
export const EXPAND_THINKING_KEY = `${SECTION}.expandThinking`;

/** Config key behind the webview's "Uncollapse subagents" toggle. */
export const EXPAND_SUBAGENT_KEY = `${SECTION}.expandSubagent`;

/** Config keys behind the "Privacy mode" toggle and its rules. */
export const PRIVACY_KEYS = [
  `${SECTION}.privacyMode`,
  `${SECTION}.privacyRules`,
];

/** Config key behind the "Line breaks" toggle. */
export const PRESERVE_LINE_BREAKS_KEY = `${SECTION}.preserveLineBreaks`;

/**
 * Config key behind the "Reduced motion" toggle. Not a restart key: the child process streams every
 * token either way, and only the pacing of the forward to the webview changes.
 */
export const REDUCED_MOTION_KEY = `${SECTION}.reducedMotion`;

/** Config key behind the "approval waiting" status-bar entry (see `src/notify`). */
export const NOTIFY_APPROVAL_KEY = `${SECTION}.notifyOnApproval`;

/** Config key behind the "Sticky approval alerts" toggle (`NotifySettings.sticky`). */
export const NOTIFY_STICKY_KEY = `${SECTION}.notifySticky`;

/** Config key behind the "Click to focus" toggle (`NotifySettings.clickToFocus`). */
export const NOTIFY_CLICK_TO_FOCUS_KEY = `${SECTION}.notifyClickToFocus`;

/** Config key for the model remembered from the last explicit chat pick. */
export const LAST_MODEL_KEY = `${SECTION}.lastModel`;

/** The property name under {@link SECTION}, for the global last-model write. */
const LAST_MODEL_PROP = 'lastModel';

/**
 * Remember the model a human explicitly picked, without restarting the runtime.
 * @returns false when the global setting already holds this model.
 */
export async function setLastModel(modelKey: string): Promise<boolean> {
  const value = modelKey.trim();
  if (!value) return false;
  const cfg = vscode.workspace.getConfiguration(SECTION);
  if (cfg.inspect(LAST_MODEL_PROP)?.globalValue === value) return false;
  await cfg.update(LAST_MODEL_PROP, value, vscode.ConfigurationTarget.Global);
  return true;
}

/** Config key for the startup thinking level (`disabled` = leave the runtime alone). */
export const THINKING_LEVEL_KEY = `${SECTION}.thinkingLevel`;

/**
 * Config key behind the per-model thinking memory. Not a restart key: the map is read at the moment a
 * level has to be chosen, and pi is told over RPC — the spawn argv never mentions it.
 */
export const THINKING_BY_MODEL_KEY = `${SECTION}.thinkingByModel`;

/** The property name under {@link SECTION}, for the three calls that write the map. */
const THINKING_BY_MODEL_PROP = 'thinkingByModel';

/**
 * The map as one scope can write it.
 *
 * Read from the target the write goes to, never from the merged setting: VS Code replaces an object
 * value rather than merging it across scopes, so merging a workspace map into the user setting would
 * copy entries the human never put there.
 */
function globalThinkingMemory(): ThinkingMemory {
  const raw = vscode.workspace
    .getConfiguration(SECTION)
    .inspect(THINKING_BY_MODEL_PROP)?.globalValue;
  return parseThinkingMemory(raw);
}

/**
 * Remember {@link level} as the level {@link modelKey} runs on, which is the whole point of
 * `amulet.thinkingByModel`: the pick survives a model switch, a session switch and a window reload,
 * where pi's own runtime reads its per-model map and never writes one from RPC.
 *
 * @returns false when the map already said this, so a repeated pick never rewrites settings.json.
 */
export async function setThinkingForModel(
  modelKey: string,
  level: ThinkingLevel,
): Promise<boolean> {
  const memory = globalThinkingMemory();
  if (memory[modelKey] === level) return false;
  await vscode.workspace
    .getConfiguration(SECTION)
    .update(
      THINKING_BY_MODEL_PROP,
      withThinkingLevel(memory, modelKey, level),
      vscode.ConfigurationTarget.Global,
    );
  return true;
}

/**
 * Drop what is remembered for {@link modelKey}, so that model goes back to whatever pi decides —
 * its own per-model map, its default level, or the level the resumed session recorded.
 *
 * @returns false when nothing was remembered, so a click that changes nothing writes nothing.
 */
export async function clearThinkingForModel(
  modelKey: string,
): Promise<boolean> {
  const memory = globalThinkingMemory();
  if (!(modelKey in memory)) return false;
  await vscode.workspace
    .getConfiguration(SECTION)
    .update(
      THINKING_BY_MODEL_PROP,
      withoutThinkingLevel(memory, modelKey),
      vscode.ConfigurationTarget.Global,
    );
  return true;
}

/** Persist {@link PiConfig.expandThinking} so the preference survives reloads. */
export async function setExpandThinking(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('expandThinking', enabled, vscode.ConfigurationTarget.Global);
}

/** Persist {@link PiConfig.expandSubagent} so the preference survives reloads. */
export async function setExpandSubagent(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('expandSubagent', enabled, vscode.ConfigurationTarget.Global);
}

/** Persist {@link PiConfig.privacyMode} so the preference survives reloads. */
export async function setPrivacyMode(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('privacyMode', enabled, vscode.ConfigurationTarget.Global);
}

/** Persist {@link PiConfig.preserveLineBreaks} so the preference survives reloads. */
export async function setPreserveLineBreaks(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('preserveLineBreaks', enabled, vscode.ConfigurationTarget.Global);
}

/**
 * Persist {@link StreamSettings.reducedMotion} so the preference survives reloads. Same route as the
 * other rendering toggles (`amulet.*`, never the child process), and the echo back is what repaces a
 * stream that is already running.
 */
export async function setReducedMotion(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('reducedMotion', enabled, vscode.ConfigurationTarget.Global);
}

/**
 * Persist {@link NotifySettings.sticky} so the preference survives reloads. Written to `amulet.*` only,
 * like the other webview toggles, and never a restart: the tier of an alert is read when it is sent.
 */
export async function setNotifySticky(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('notifySticky', enabled, vscode.ConfigurationTarget.Global);
}

/**
 * Persist {@link NotifySettings.clickToFocus} so the preference survives reloads. Same route and same
 * non-restart as {@link setNotifySticky}: the next alert decides from the new value.
 */
export async function setNotifyClickToFocus(enabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update('notifyClickToFocus', enabled, vscode.ConfigurationTarget.Global);
}

/** Config keys whose change should trigger a runtime restart. */
export const RESTART_KEYS = [
  `${SECTION}.binaryPath`,
  `${SECTION}.agentDir`,
  `${SECTION}.defaultModel`,
  `${SECTION}.extraArgs`,
  // Like `extraArgs`, this one is spawn argv: the bridge is loaded by the child at startup only.
  `${SECTION}.contextEditing`,
];

/** {@link key} and, for a namespaced key, its pre-rebrand {@link LEGACY_SECTION} twin. */
export function keyWithLegacy(key: string): string[] {
  return key.startsWith(`${SECTION}.`)
    ? [key, `${LEGACY_SECTION}.${key.slice(SECTION.length + 1)}`]
    : [key];
}

/** Like {@link vscode.ConfigurationChangeEvent.affectsConfiguration}, but for both namespaces. */
export function affectsSetting(
  e: vscode.ConfigurationChangeEvent,
  key: string,
): boolean {
  return keyWithLegacy(key).some((k) => e.affectsConfiguration(k));
}

export function affectsRestart(e: vscode.ConfigurationChangeEvent): boolean {
  return RESTART_KEYS.some((key) => affectsSetting(e, key));
}
