/**
 * Plone's text indexes (SearchableText, Title), as their lexicon reads words.
 *
 * plone_lexicon (Products/CMFPlone/profiles/default/catalog.xml) is the
 * "Unicode Whitespace splitter" and the "Unicode Ignoring Accents Case
 * Normalizer" (Products/CMFPlone/UnicodeSplitter):
 *
 * - words are runs of Unicode word characters (`\w+` with re.UNICODE), so an
 *   accented letter is part of its word and a hyphen splits two;
 * - a word starting with a Latin letter (U+0041 to U+024F) loses its accents
 *   (plone.i18n's baseNormalize, unidecode) and is lowercased.
 *
 * A search's words go through the same lexicon, so "annonce", "annoncé" and
 * "ANNONCÉ" find the same pages, and "never-dated" finds "never-dated".
 * @querystring-search also turns a hyphen into a space before adding its
 * wildcards (plone.base.utils.munge_search_term).
 *
 * And a search of one item's path (path.depth=0) is the catalog's, which holds
 * the pages created since, not only the ones the site started with.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mintToken } from "./mock-tokens.js";

process.env.SKIP_CONTENT_VALIDATION = "true";
const { app, ready } = await import("./mock-plone-api.js");

const TOKEN = mintToken("admin");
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

const paths = (found) => found.items.map((i) => new URL(i["@id"]).pathname);

const search = async (params) => paths(await get(`/@search?${new URLSearchParams(params)}`));

const querystringSearch = async (index, value) =>
  paths(
    await (
      await post("/@querystring-search", {
        query: [{ i: index, o: "plone.app.querystring.operation.string.contains", v: value }],
      })
    ).json(),
  );

before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
  for (const [id, title] of [
    ["budget-annonce", "Budget annoncé"],
    ["never-dated-report", "Never-dated report"],
    ["a-propos-de-nous", "À propos de nous"],
  ]) {
    const res = await post("/", { "@type": "Document", title, id });
    assert.equal(res.status, 201);
  }
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe("SearchableText", () => {
  for (const word of ["annoncé", "annonce", "ANNONCÉ"]) {
    it(`finds "Budget annoncé" by "${word}"`, async () => {
      assert.ok((await search({ SearchableText: word })).includes("/budget-annonce"));
    });
  }

  it("finds a word that is one accented letter", async () => {
    assert.ok((await search({ SearchableText: "à" })).includes("/a-propos-de-nous"));
  });

  it("finds a hyphenated word by itself", async () => {
    assert.ok((await search({ SearchableText: "never-dated" })).includes("/never-dated-report"));
  });

  it("finds an accented word through @querystring-search", async () => {
    assert.ok((await querystringSearch("SearchableText", "annoncé")).includes("/budget-annonce"));
  });

  it("finds a hyphenated word through @querystring-search", async () => {
    assert.ok((await querystringSearch("SearchableText", "never-dated")).includes("/never-dated-report"));
  });
});

describe("Title", () => {
  it("ignores accents, as its lexicon is the same", async () => {
    assert.ok((await search({ Title: "annonce" })).includes("/budget-annonce"));
  });

  it("splits a hyphenated word", async () => {
    assert.ok((await search({ Title: "never-dated" })).includes("/never-dated-report"));
  });
});

describe("path.depth=0", () => {
  it("finds a page created since the site started", async () => {
    assert.deepEqual(await search({ "path.query": "/budget-annonce", "path.depth": "0" }), [
      "/budget-annonce",
    ]);
  });

  it("finds it as the context of the search", async () => {
    assert.deepEqual(paths(await get("/budget-annonce/@search?path.depth=0")), ["/budget-annonce"]);
  });
});
