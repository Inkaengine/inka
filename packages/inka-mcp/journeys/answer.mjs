#!/usr/bin/env node
/**
 * The person's answer to a question the site puts to them (deleting a page,
 * publishing one: server.mjs, personAgrees). A headless run has no one to
 * show the question to, so Claude Code hands it to this, its Elicitation
 * hook, which answers as the journey says its person would and keeps the
 * question for the run's results.
 *
 *   node answer.mjs <accept|decline> <file to append each question to>
 *
 * Reads the hook's input on stdin, and prints the answer as the hook's output.
 */
import { appendFileSync } from 'node:fs';

const [action, kept] = process.argv.slice(2);
if (!['accept', 'decline'].includes(action) || !kept) {
  process.stderr.write('usage: answer.mjs <accept|decline> <file to append each question to>\n');
  process.exit(1);
}

let input = '';
for await (const chunk of process.stdin) input += chunk;
const { message } = JSON.parse(input);
appendFileSync(kept, `${JSON.stringify({ question: message, answer: action })}\n`);
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'Elicitation', action, ...(action === 'accept' && { content: {} }) },
}));
