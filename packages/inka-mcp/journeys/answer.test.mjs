/**
 * A headless run answers the site's question for its person (answer.mjs, as
 * Claude Code's Elicitation hook), and keeps what was asked.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Beside this file (the suite's jsdom replaces URL, so not `new URL(…, import.meta.url)`).
const ANSWER = join(dirname(fileURLToPath(import.meta.url)), 'answer.mjs');
const QUESTION = 'Publish: "Open day" (/open-day)? It is Private now.';

/** Run the hook as Claude Code does: its input on stdin, its answer on stdout. */
const asked = (args, message = QUESTION) => spawnSync(process.execPath, [ANSWER, ...args], {
  input: JSON.stringify({ hook_event_name: 'Elicitation', mcp_server_name: 'inka', mode: 'form', message, requested_schema: { type: 'object', properties: {} } }),
  encoding: 'utf8',
});

describe('the person\'s answer to a question from the site', () => {
  let dir;
  let kept;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'inka-answer-'));
    kept = join(dir, 'questions.jsonl');
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it('says yes, with nothing filled in, as the question has nothing to fill', () => {
    const run = asked(['accept', kept]);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content: {} } });
  });

  it('says no', () => {
    const run = asked(['decline', kept]);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } });
  });

  it('keeps each question and its answer, in the order asked', () => {
    asked(['decline', kept]);
    asked(['decline', kept], 'Delete "Visiting" (/visit)? This cannot be undone.');
    expect(readFileSync(kept, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      { question: QUESTION, answer: 'decline' },
      { question: 'Delete "Visiting" (/visit)? This cannot be undone.', answer: 'decline' },
    ]);
  });

  // Anything else would leave the question to a dialog no one is there to see.
  it('refuses an answer that is neither, and answers nothing', () => {
    const run = asked(['maybe', kept]);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(existsSync(kept)).toBe(false);
  });
});
