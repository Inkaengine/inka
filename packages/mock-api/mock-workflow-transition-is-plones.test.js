/**
 * A @workflow transition, as plone.restapi answers it
 * (services/workflow/transition.py) over CMFCore's workflow tool
 * (Products/CMFCore/WorkflowTool.py). Read from their source:
 *
 * - recurse_transition applies the dates sent and dates an undated item
 *   BEFORE the workflow step, then skips the step for an item with no
 *   workflow (`continue`, so its children aren't visited either).
 * - A transition the item can't make raises WorkflowException ("No workflow
 *   provides the '${action_id}' action."), unless the item is already in that
 *   transition's destination state (is_same_state): then it's no error. The
 *   service returns the error as a 400 rather than raising it, so the
 *   request's changes (the date) are committed.
 * - The answer is the item's last review_history entry; an item with no
 *   workflow has none, so getInfoFor raises "No workflow provides
 *   '${name}' information." and that is the 400 it answers.
 * - The error message is `translate(str(e))`: str() of the Message is its
 *   msgid, so the ${...} placeholders are not filled in.
 * - include_children repeats it all, dates included, for every item inside a
 *   folderish one, depth first.
 * - Dates are serialised without microseconds, with a "+00:00" offset
 *   (serializer/converters.py, datetimelike_to_iso).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mintToken } from "./mock-tokens.js";

process.env.SKIP_CONTENT_VALIDATION = "true";
const { app, ready } = await import("./mock-plone-api.js");

const TOKEN = mintToken("admin");
const PLONE_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$/;
let server, baseUrl;

const headers = {
  "Content-Type": "application/json",
  Accept: "application/json",
  Authorization: `Bearer ${TOKEN}`,
};

const post = (path, body) =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

const get = async (path) => (await fetch(`${baseUrl}${path}`, { headers })).json();

const createPage = async (parent, id) => {
  const res = await post(parent, { "@type": "Document", title: id, id });
  assert.equal(res.status, 201);
};

const createFile = async (parent, id) => {
  const res = await post(parent, {
    "@type": "File",
    title: id,
    id,
    file: { data: "aGVsbG8=", encoding: "base64", filename: `${id}.txt`, "content-type": "text/plain" },
  });
  assert.equal(res.status, 201);
  return new URL((await res.json())["@id"]).pathname;
};

before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe("a transition to the state the item is already in", () => {
  it("is no error, and changes nothing but the date", async () => {
    await createPage("/", "already-published");
    await post("/already-published/@workflow/publish", {});
    const before = await get("/already-published/@workflow");
    const res = await post("/already-published/@workflow/publish", {});
    assert.equal(res.status, 200, await res.clone().text());
    const after = await get("/already-published/@workflow");
    assert.equal(after.state.id, "published");
    assert.equal(after.history.length, before.history.length, "no new history entry");
  });

  it("answers with the item's last history entry", async () => {
    await createPage("/", "already-private");
    const res = await post("/already-private/@workflow/retract", {});
    assert.equal(res.status, 200, await res.clone().text());
    const { history } = await get("/already-private/@workflow");
    assert.equal((await res.json()).review_state, history.at(-1).review_state);
  });
});

describe("a transition the item can't make", () => {
  it("answers a WorkflowException, its placeholder unfilled", async () => {
    await createPage("/", "cannot-submit");
    await post("/cannot-submit/@workflow/publish", {});
    const res = await post("/cannot-submit/@workflow/submit", {});
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), {
      error: {
        type: "WorkflowException",
        message: "No workflow provides the '${action_id}' action.",
      },
    });
    assert.equal((await get("/cannot-submit")).review_state, "published");
  });

  it("still dates an undated item", async () => {
    // From private, retract and reject lead back to private (no error), so
    // the failing one is a transition the workflow doesn't define.
    await createPage("/", "undated-cannot");
    const res = await post("/undated-cannot/@workflow/frobnicate", {});
    assert.equal(res.status, 400);
    assert.ok((await get("/undated-cannot")).effective, "dated before the workflow step failed");
  });
});

describe("a transition of an item with no workflow", () => {
  it("answers a WorkflowException for the history it doesn't have, and dates it", async () => {
    const file = await createFile("/", "no-workflow-file");
    const res = await post(`${file}/@workflow/publish`, {});
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), {
      error: {
        type: "WorkflowException",
        message: "No workflow provides '${name}' information.",
      },
    });
    const after = await get(file);
    assert.equal(after.review_state, null);
    assert.ok(after.effective, "dated though it has no workflow");
  });
});

describe("include_children", () => {
  it("makes the transition for everything inside, and dates it all", async () => {
    await createPage("/", "tree");
    await createPage("/tree", "branch");
    await createPage("/tree/branch", "leaf");
    const file = await createFile("/tree", "tree-file");
    const res = await post("/tree/@workflow/publish", { include_children: true });
    assert.equal(res.status, 200, await res.clone().text());
    for (const path of ["/tree", "/tree/branch", "/tree/branch/leaf"]) {
      const item = await get(path);
      assert.equal(item.review_state, "published", `${path} is published`);
      assert.ok(item.effective, `${path} is dated`);
    }
    const stored = await get(file);
    assert.equal(stored.review_state, null);
    assert.ok(stored.effective, "a File inside is dated, with no transition");
  });

  it("gives everything inside the dates sent", async () => {
    await createPage("/", "dated-tree");
    await createPage("/dated-tree", "dated-leaf");
    const res = await post("/dated-tree/@workflow/publish", {
      include_children: true,
      effective: "2024-07-01T09:00:00+00:00",
    });
    assert.equal(res.status, 200, await res.clone().text());
    const leaf = await get("/dated-tree/dated-leaf");
    assert.equal(Date.parse(leaf.effective), Date.parse("2024-07-01T09:00:00+00:00"));
  });

  it("leaves what's inside alone without it", async () => {
    await createPage("/", "lone-tree");
    await createPage("/lone-tree", "lone-leaf");
    await post("/lone-tree/@workflow/publish", {});
    const leaf = await get("/lone-tree/lone-leaf");
    assert.equal(leaf.review_state, "private");
    assert.equal(leaf.effective ?? null, null);
  });
});

describe("the dates a transition writes", () => {
  it("are Plone's: whole seconds, with a +00:00 offset", async () => {
    await createPage("/", "date-format");
    const res = await post("/date-format/@workflow/publish", {});
    const record = await res.json();
    assert.match(record.time, PLONE_DATE);
    assert.match((await get("/date-format")).effective, PLONE_DATE);
  });
});
