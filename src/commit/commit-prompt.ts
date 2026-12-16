/**
 * The words a commit message is asked for, and the words that come back.
 *
 * Two rules shape this file. The first is that the request is *self-contained*: the child that answers
 * has no tools, no `AGENTS.md` and no memory of the conversation, so the branch, the recent commits, the
 * file list and the diffs all have to be in the text (see `src/commit/git-changes.ts` for where they
 * come from). The second is that the answer is destined for a text box a human will read, so anything
 * the model wraps around the message — a fence, a label, quotes, a preamble — is stripped here rather
 * than explained to the user as an error.
 *
 * Nothing here names a model or a provider: the format rules are the ones Git people already follow
 * (Conventional Commits), and the repository-specific ones come from `amulet.commitInstructions`.
 */

import type { GitChanges } from './git-changes';

/**
 * The system prompt of a generation request. It replaces pi's coding-assistant preamble, so the child is
 * never invited to behave like an agent.
 */
export const COMMIT_SYSTEM_PROMPT = `You write Git commit messages. You are given a branch, the recent commits of the repository, the files that changed and their diffs. Answer with the commit message, and nothing else.

Format:
- Subject: a Conventional Commits line, at most 72 characters: <type>[(<scope>)]: <description>. Use "feat" for a new capability, "fix" for a repair, and docs, refactor, perf, test, build, ci, chore or style where they describe the change better. The scope is the changed area, never a file path; leave it out when unsure.
- Description: imperative mood ("add", not "added"), lower case, no trailing period, and it names the intent rather than the files touched.
- Body: only when the why is not obvious from the subject. Plain prose, wrapped at about 72 characters, a blank line between paragraphs. Explain the reason and the trade-off, never re-read the diff line by line.
- Footer: "BREAKING CHANGE: ..." only when the change really breaks an existing caller.

Rules:
- Match the style of the recent commits when they are consistent with each other.
- Say only what the diff shows. Never invent behaviour, never name a file that is not in the change list.
- Plain text. No Markdown, no code fences, no quotes around the message, no "Commit message:" label, no emoji, no trailers about AI, co-authors or tools.
- When several unrelated things changed, describe the largest one and let the rest go.`;

/** Levels of separation for the append rule in {@link mergeIntoDraft}. */
const DRAFT_GAP = '\n\n';

/**
 * The system prompt plus the user's own rules. Appended, not substituted: the format contract above is
 * what {@link cleanCommitMessage} and the input box expect, and a repo's convention is about *content*.
 */
export function buildCommitSystemPrompt(extraInstructions: string): string {
  const extra = extraInstructions.trim();
  if (!extra) return COMMIT_SYSTEM_PROMPT;
  return `${COMMIT_SYSTEM_PROMPT}\n\nRules from the repository owner, which win over the style advice above:\n${extra}`;
}

/** The user message: the evidence, in sections, then the ask. */
export function buildCommitRequest(changes: GitChanges): string {
  const lines: string[] = [];
  if (changes.branch) lines.push(`Branch: ${changes.branch}`, '');
  if (changes.recentCommits.length > 0) {
    lines.push('Recent commits:', ...changes.recentCommits, '');
  }
  lines.push(
    changes.scope === 'staged'
      ? 'Staged changes:'
      : 'Changes (nothing is staged, so these are working-tree changes plus untracked files):',
  );
  for (const file of changes.files) lines.push(`${file.status}\t${file.path}`);
  lines.push('');
  for (const note of changes.notes) lines.push(`Note: ${note}`);
  if (changes.notes.length > 0) lines.push('');
  if (changes.diffs.length > 0) {
    lines.push('Diffs:');
    for (const diff of changes.diffs) lines.push(diff.text, '');
  } else {
    lines.push(
      'No textual diff is available (new files, or content not shown).',
      '',
    );
  }
  lines.push('Write the commit message for these changes.');
  return lines.join('\n');
}

const FENCE = /^\s*(```|~~~)/;
const LEADING_LABEL =
  /^(?:commit\s+message|message|subject|suggested\s+message)\s*[:\-–—]\s*(.*)$/i;
/** A sentence *about* the answer instead of the answer, which a chatty model sometimes prefixes. */
const CHATTY_OPENING = /^(?:here|that|this|these|my|the|i)\b/i;
/** A line that already reads like a commit subject is never narration about it. */
const SUBJECT_SHAPE = /^[a-z]+(\([^)]*\))?!?:\s/i;

function isPreambleLine(line: string): boolean {
  const text = line.trim();
  if (!text || SUBJECT_SHAPE.test(text)) return false;
  return (
    CHATTY_OPENING.test(text) &&
    /\bmessage\b|\bcommit\b/i.test(text) &&
    text.split(/\s+/).length <= 12
  );
}

/**
 * The message, out of whatever the model sent.
 *
 * Fences and a labelling first line are the two ways every model occasionally wraps a message, and both
 * are removable without guessing; a whole reply wrapped in quotes is the third. Anything deeper — a
 * paragraph of prose before the subject — is left alone rather than guessed away, because the human
 * reading the box can delete a sentence more cheaply than the extension can decide which one was junk.
 */
export function cleanCommitMessage(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && (!lines[0].trim() || FENCE.test(lines[0])))
    lines.shift();
  while (
    lines.length > 0 &&
    (!lines[lines.length - 1].trim() || FENCE.test(lines[lines.length - 1]))
  ) {
    lines.pop();
  }
  const first = lines[0]?.trim() ?? '';
  if (isPreambleLine(first)) lines.shift();
  const labelled = LEADING_LABEL.exec(lines[0]?.trim() ?? '');
  if (labelled) {
    if (labelled[1]) lines[0] = labelled[1];
    else lines.shift();
  }
  let text = lines
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, DRAFT_GAP)
    .trim();
  const quoted =
    text.length > 1 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")));
  if (quoted) text = text.slice(1, -1).trim();
  return text;
}

/**
 * Put a generated message into a commit draft that may already hold one.
 *
 * The draft is the user's, so it is never overwritten: the message is appended below it. The one
 * exception is the text this button wrote on the previous click — a second press is a request for a
 * *better* message, not for two subjects stacked on one commit — so that tail is replaced.
 */
export function mergeIntoDraft(
  current: string,
  generated: string,
  previouslyGenerated?: string,
): string {
  const draft = (current ?? '').trimEnd();
  const previous = previouslyGenerated?.trim();
  if (previous && draft.endsWith(previous)) {
    const head = draft.slice(0, draft.length - previous.length).trimEnd();
    return head ? `${head}${DRAFT_GAP}${generated}` : generated;
  }
  if (!draft) return generated;
  return `${draft}${DRAFT_GAP}${generated}`;
}
