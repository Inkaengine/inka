/**
 * A page embeds another site's player (a YouTube or Vimeo video): the browser's
 * `load` waits for that frame too, so a check of OUR page waited on THEIR
 * server, and timed out whenever it was slow to answer the runner.
 * answerOutsideEmbeds answers another site's frame at once, empty, so loading a
 * page waits for the page and what it serves itself, and nothing else.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type Browser } from '@playwright/test';
import { answerOutsideEmbeds } from './PageIntegrityHelper';

const listen = async (server: http.Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe('a page embedding another site', () => {
  let browser: Browser;
  let ours: http.Server;
  let theirs: http.Server;
  let oursUrl: string;
  let theirsUrl: string;

  beforeAll(async () => {
    // Another site that never answers.
    theirs = http.createServer(() => {});
    theirsUrl = await listen(theirs);
    ours = http.createServer((req, res) => {
      if (req.url === '/frame') {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<p>Our own frame</p>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        `<h1>Media</h1><iframe src="${theirsUrl}/embed/video"></iframe><iframe id="own" src="/frame"></iframe>`,
      );
    });
    oursUrl = await listen(ours);
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    theirs?.closeAllConnections();
    await new Promise((resolve) => theirs?.close(resolve));
    await new Promise((resolve) => ours?.close(resolve));
  });

  test('loads without waiting for the other site', async () => {
    const page = await browser.newPage();
    await answerOutsideEmbeds(page, [oursUrl]);
    await page.goto(`${oursUrl}/media`, { timeout: 3000 });
    expect(await page.locator('h1').textContent()).toBe('Media');
    await page.close();
  });

  test("still loads the page's own frames", async () => {
    const page = await browser.newPage();
    await answerOutsideEmbeds(page, [oursUrl]);
    await page.goto(`${oursUrl}/media`, { timeout: 3000 });
    expect(await page.frameLocator('#own').locator('p').textContent()).toBe('Our own frame');
    await page.close();
  });
});
