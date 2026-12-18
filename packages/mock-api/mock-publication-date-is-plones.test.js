/**
 * A page's publishing date (`effective`), as Plone keeps and reports it.
 *
 * - plone.restapi's @workflow sets `effective` to now on any transition of an
 *   item that has none (services/workflow/transition.py, recurse_transition:
 *   `if obj.EffectiveDate() == "None": obj.setEffectiveDate(DateTime())`).
 *   The dates sent with the transition are applied first, even null, so one
 *   that clears the item's date has it dated now; otherwise the item's own
 *   date is kept.
 * - The catalog reports an item with no publishing date as the epoch's eve,
 *   1969-12-31T00:00:00+00:00 (checked on a Plone 6.2 site's @search), never
 *   as its creation date.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mintToken } from "./mock-tokens.js";

process.env.SKIP_CONTENT_VALIDATION = "true";
const { app, ready } = await import("./mock-plone-api.js");

const TOKEN = mintToken("admin");
const UNSET = "1969-12-31T00:00:00+00:00";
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

const createPage = async (id, extra = {}) => {
  const res = await post("/", { "@type": "Document", title: id, id, ...extra });
  assert.equal(res.status, 201);
};

const searchResult = async (id) => {
  const found = await get(`/@search?SearchableText=${id}`);
  const item = found.items.find((i) => new URL(i["@id"]).pathname === `/${id}`);
  assert.ok(item, `/${id} is found`);
  return item;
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

describe("a transition of an item with no publishing date", () => {
  it("dates publishing it now", async () => {
    await createPage("date-on-publish");
    const before = Date.now();
    const res = await post("/date-on-publish/@workflow/publish", {});
    assert.equal(res.status, 200);
    const { effective } = await get("/date-on-publish");
    assert.ok(effective, "publishing gave it a publishing date");
    const at = Date.parse(effective);
    assert.ok(
      at >= before - 1000 && at <= Date.now() + 1000,
      `${effective} is now`,
    );
  });

  it("dates any transition, not only publish", async () => {
    await createPage("date-on-submit");
    const res = await post("/date-on-submit/@workflow/submit", {});
    assert.equal(res.status, 200);
    const { effective } = await get("/date-on-submit");
    assert.ok(effective, "submitting gave it a publishing date");
  });

  it("keeps a date sent with the transition", async () => {
    await createPage("date-sent");
    const res = await post("/date-sent/@workflow/publish", {
      effective: "2024-07-01T09:00:00+00:00",
    });
    assert.equal(res.status, 200);
    const { effective } = await get("/date-sent");
    assert.equal(Date.parse(effective), Date.parse("2024-07-01T09:00:00+00:00"));
  });
});

describe("a transition of an item with a publishing date", () => {
  it("keeps the date it has", async () => {
    await createPage("date-kept", { effective: "2023-03-15T10:00:00+00:00" });
    const res = await post("/date-kept/@workflow/publish", {});
    assert.equal(res.status, 200);
    const { effective } = await get("/date-kept");
    assert.equal(Date.parse(effective), Date.parse("2023-03-15T10:00:00+00:00"));
  });

  it("dates it now when the transition clears its date", async () => {
    await createPage("date-cleared", { effective: "2023-03-15T10:00:00+00:00" });
    const before = Date.now();
    const res = await post("/date-cleared/@workflow/publish", { effective: null });
    assert.equal(res.status, 200);
    const { effective } = await get("/date-cleared");
    assert.ok(Date.parse(effective) >= before - 1000, `${effective} is now`);
  });
});

describe("search results", () => {
  it("report an item with no publishing date as the epoch's eve, not its creation date", async () => {
    await createPage("neverdated");
    const item = await searchResult("neverdated");
    assert.equal(item.effective, UNSET);
  });

  it("report an item's own publishing date", async () => {
    await createPage("ownlydated", { effective: "2025-11-27T17:56:00+00:00" });
    const item = await searchResult("ownlydated");
    assert.equal(Date.parse(item.effective), Date.parse("2025-11-27T17:56:00+00:00"));
  });
});
