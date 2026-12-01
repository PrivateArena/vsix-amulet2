import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tempDir } from '../../test/temp-sandbox';
import {
  MAX_TRACKED_SUBAGENT_LOGS,
  SubagentLogIndex,
  isReadableArtifact,
  isReadableLogfile,
  isReadableReportfile,
  noteSubagentEventLogs,
  pathForKind,
  readSubagentLogPaths,
} from './subagent-logs';

const TRANSCRIPT =
  '/home/u/.pi/agent/sessions/--proj--/subagent/2026-11-19T10-00-00-000_abc.jsonl';
const RUN_LOG = '/tmp/pi-subagent/2026-11-19T10-00-00-000_explore_abc.jsonl';
const REPORT =
  '/home/u/.pi/agent/sessions/--proj--/subagent/2026-11-19T10-00-00-000_abc.report.md';

describe('readSubagentLogPaths', () => {
  it('reads the paths a subagent reports', () => {
    expect(
      readSubagentLogPaths({
        childSessionFile: TRANSCRIPT,
        turnLogFile: RUN_LOG,
      }),
    ).toEqual({ transcript: TRANSCRIPT, log: RUN_LOG });
    // The report is the settled result's own field (`composeResult`), never a progress one.
    expect(readSubagentLogPaths({ reportFile: REPORT })).toEqual({
      report: REPORT,
    });
    expect(
      readSubagentLogPaths({
        childSessionFile: TRANSCRIPT,
        turnLogFile: RUN_LOG,
        reportFile: REPORT,
      }),
    ).toEqual({ transcript: TRANSCRIPT, log: RUN_LOG, report: REPORT });
  });

  it('is undefined for anything that names no file', () => {
    expect(readSubagentLogPaths(undefined)).toBeUndefined();
    expect(readSubagentLogPaths(null)).toBeUndefined();
    expect(readSubagentLogPaths('running')).toBeUndefined();
    expect(
      readSubagentLogPaths({ status: 'running', turns: 3 }),
    ).toBeUndefined();
    // An empty string is not a path: some runtimes report a known-empty field.
    expect(readSubagentLogPaths({ childSessionFile: '  ' })).toBeUndefined();
    expect(readSubagentLogPaths({ reportFile: '' })).toBeUndefined();
  });
});

describe('pathForKind', () => {
  it('opens the artifact that was asked for, and nothing when it was never reported', () => {
    const paths = { transcript: TRANSCRIPT, log: RUN_LOG, report: REPORT };
    expect(pathForKind(paths, 'transcript')).toBe(TRANSCRIPT);
    expect(pathForKind(paths, 'runLog')).toBe(RUN_LOG);
    expect(pathForKind(paths, 'report')).toBe(REPORT);
    // A live run has no report: falling back to the transcript would open the wrong file.
    expect(pathForKind({ transcript: TRANSCRIPT }, 'report')).toBeUndefined();
    expect(pathForKind({ log: RUN_LOG }, 'runLog')).toBe(RUN_LOG);
    expect(pathForKind({ transcript: TRANSCRIPT }, 'runLog')).toBeUndefined();
    expect(pathForKind(undefined, 'transcript')).toBeUndefined();
  });
});

describe('SubagentLogIndex', () => {
  it('records the paths a call reported and merges a later, fuller payload', () => {
    const index = new SubagentLogIndex();
    // A progress update can name the run log before the transcript file exists.
    index.note('call-1', { turnLogFile: RUN_LOG });
    expect(index.pathsOf('call-1')).toEqual({ log: RUN_LOG });
    index.note('call-1', { childSessionFile: TRANSCRIPT });
    expect(index.pathsOf('call-1')).toEqual({
      transcript: TRANSCRIPT,
      log: RUN_LOG,
    });
    // The settled result is the first payload that names the spilled report.
    index.note('call-1', { reportFile: REPORT });
    expect(index.pathsOf('call-1')).toEqual({
      transcript: TRANSCRIPT,
      log: RUN_LOG,
      report: REPORT,
    });
  });

  it('keeps a report recorded on its own', () => {
    const index = new SubagentLogIndex();
    index.note('call-1', { reportFile: REPORT });
    expect(index.pathsOf('call-1')).toEqual({ report: REPORT });
    expect(pathForKind(index.pathsOf('call-1'), 'report')).toBe(REPORT);
  });

  it('stores nothing for an ordinary tool result', () => {
    const index = new SubagentLogIndex();
    index.note('bash-1', { output: 'ok' });
    expect(index.pathsOf('bash-1')).toBeUndefined();
  });

  it('seeds from the tool results of a history snapshot', () => {
    const index = new SubagentLogIndex();
    index.seed([
      { role: 'user', content: 'go' },
      {
        role: 'toolResult',
        toolCallId: 'call-1',
        content: [],
        details: {
          childSessionFile: TRANSCRIPT,
          reportFile: REPORT,
        },
      },
      // A row whose id is not a string is not a tool result, whatever the wire says.
      { role: 'toolResult', content: [] },
    ] as never);
    expect(index.pathsOf('call-1')?.transcript).toBe(TRANSCRIPT);
    // A card reloaded into a fresh window can still offer its report link.
    expect(index.pathsOf('call-1')?.report).toBe(REPORT);
  });

  it('forgets every run when the session or the child changes', () => {
    const index = new SubagentLogIndex();
    index.note('call-1', { childSessionFile: TRANSCRIPT });
    index.clear();
    expect(index.pathsOf('call-1')).toBeUndefined();
  });

  it('drops the oldest run past its budget', () => {
    const index = new SubagentLogIndex();
    for (let i = 0; i <= MAX_TRACKED_SUBAGENT_LOGS; i++) {
      index.note(`call-${i}`, { childSessionFile: `${TRANSCRIPT}#${i}` });
    }
    expect(index.pathsOf('call-0')).toBeUndefined();
    expect(index.pathsOf(`call-${MAX_TRACKED_SUBAGENT_LOGS}`)).toBeDefined();
  });
});

describe('noteSubagentEventLogs', () => {
  it('reads a live progress payload and a settled result alike', () => {
    const index = new SubagentLogIndex();
    noteSubagentEventLogs(index, {
      type: 'tool_execution_update',
      toolCallId: 'call-1',
      partialResult: { details: { childSessionFile: TRANSCRIPT } },
    });
    expect(index.pathsOf('call-1')?.transcript).toBe(TRANSCRIPT);
    noteSubagentEventLogs(index, {
      type: 'tool_execution_end',
      toolCallId: 'call-1',
      result: {
        details: { turnLogFile: RUN_LOG, reportFile: REPORT },
      },
    });
    expect(index.pathsOf('call-1')).toEqual({
      transcript: TRANSCRIPT,
      log: RUN_LOG,
      report: REPORT,
    });
  });

  it('ignores events with no result payload at all', () => {
    const index = new SubagentLogIndex();
    noteSubagentEventLogs(index, {
      type: 'tool_execution_start',
      toolCallId: 'c',
    });
    noteSubagentEventLogs(index, { type: 'turn_end' });
    expect(index.pathsOf('c')).toBeUndefined();
  });
});

describe('isReadableLogfile', () => {
  it('refuses anything that is not a session file, and any path that is not there', () => {
    // Refused before the disk is touched: a payload that names `~/.ssh/id_rsa` is not opened to look at it.
    expect(isReadableLogfile('/tmp/pi-subagent/run.log')).toBe(false);
    expect(isReadableLogfile('/home/u/.ssh/config')).toBe(false);
    expect(isReadableLogfile('/tmp/definitely-not-here-41f.jsonl')).toBe(false);
    // A report is not a transcript: the jsonl check refuses it even though it is a real file (see below).
    expect(isReadableLogfile(REPORT)).toBe(false);
  });

  it('accepts a transcript that exists', () => {
    const dir = tempDir('subagent-logs');
    const file = path.join(dir, '2026-11-19T10-00-00-000_abc.jsonl');
    fs.writeFileSync(file, '{"type":"session"}\n');
    expect(isReadableLogfile(file)).toBe(true);
    // A directory is not a file, however it is named.
    expect(isReadableLogfile(dir)).toBe(false);
  });
});

describe('isReadableReportfile', () => {
  it('refuses anything that is not markdown, and any report that is not there', () => {
    // Retention may have eaten the report while the card stayed on screen; and a payload that named a
    // transcript (or anything else) is not opened as a report.
    expect(isReadableReportfile('/tmp/definitely-not-here-41f.report.md')).toBe(
      false,
    );
    expect(isReadableReportfile(TRANSCRIPT)).toBe(false);
    expect(isReadableReportfile('/home/u/.ssh/config')).toBe(false);
  });

  it('accepts a spilled report that exists', () => {
    const dir = tempDir('subagent-logs');
    const file = path.join(dir, '2026-11-19T10-00-00-000_abc.report.md');
    fs.writeFileSync(file, '# Subagent report\n');
    expect(isReadableReportfile(file)).toBe(true);
    expect(isReadableReportfile(dir)).toBe(false);
  });
});

describe('isReadableArtifact', () => {
  it('applies the check the artifact kind asks for', () => {
    const dir = tempDir('subagent-logs');
    const transcript = path.join(dir, 'run.jsonl');
    const report = path.join(dir, 'run.report.md');
    fs.writeFileSync(transcript, '{"type":"session"}\n');
    fs.writeFileSync(report, '# Report\n');
    expect(isReadableArtifact(transcript, 'transcript')).toBe(true);
    expect(isReadableArtifact(report, 'report')).toBe(true);
    // The other way round, each file is the wrong kind of artifact.
    expect(isReadableArtifact(transcript, 'report')).toBe(false);
    expect(isReadableArtifact(report, 'transcript')).toBe(false);
    expect(isReadableArtifact(report, 'runLog')).toBe(false);
    expect(isReadableArtifact(path.join(dir, 'gone.md'), 'report')).toBe(false);
  });
});
