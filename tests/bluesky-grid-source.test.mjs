import assert from "node:assert/strict";
import test from "node:test";
import {
  imageFromPost,
  normalizeBlueskyOcrText,
  parseBlueskyAltText,
} from "../lib/blueskyGridSource.mjs";

const labels = new Set([
  "Cardinals",
  "Padres",
  "2K+ K",
  "Rangers",
  "Tigers",
  "Twins",
]);

test("parses structured alt text with a semicolon between axes", () => {
  assert.deepEqual(
    parseBlueskyAltText(
      "Columns: Cardinals, Padres, 2K+ K; Rows: Rangers, Tigers, Twins",
      labels
    ),
    {
      rows: ["Rangers", "Tigers", "Twins"],
      cols: ["Cardinals", "Padres", "2K+ K"],
    }
  );
});

test("parses row-first alt text and numbered category lists", () => {
  assert.deepEqual(
    parseBlueskyAltText(
      "Rows: 1. Rangers, 2. Tigers, 3. Twins. Columns: 1) Cardinals, 2) Padres, 3) 2K+ K",
      labels
    ),
    {
      rows: ["Rangers", "Tigers", "Twins"],
      cols: ["Cardinals", "Padres", "2K+ K"],
    }
  );
});

test("rejects incomplete or unrecognized alt text", () => {
  assert.equal(
    parseBlueskyAltText("Columns: Cardinals, Padres, 2K+ K", labels),
    null
  );
  assert.equal(
    parseBlueskyAltText(
      "Columns: Cardinals, Padres, Unknown; Rows: Rangers, Tigers, Twins",
      labels
    ),
    null
  );
});

test("normalizes the verbose pitching label read from grid #1340", () => {
  assert.equal(
    normalizeBlueskyOcrText("2000+ K\nCAREER\nPITCHING", labels),
    "2K+ K"
  );
});

test("normalizes the expanded shortstop category in Bluesky grid images", () => {
  assert.equal(
    normalizeBlueskyOcrText("PLAYED\nSHORTSTOP\nMIN. 1 GAME", new Set(["SS"])),
    "SS"
  );
});

test("does not turn arbitrary OCR into a short category label", () => {
  assert.equal(normalizeBlueskyOcrText("PITCHING", new Set(["P"])), null);
});

test("reads the fullsize URL from Bluesky feed embed views", () => {
  const did = "did:plc:f2nw3qgxkz7xeyvjvj7hsikg";
  assert.deepEqual(
    imageFromPost({
      embed: {
        images: [
          {
            fullsize: `https://cdn.bsky.app/img/feed_fullsize/plain/${did}/bafkreitest`,
            alt: "",
          },
        ],
      },
    }),
    {
      url: `https://cdn.bsky.app/img/feed_fullsize/plain/${did}/bafkreitest`,
      alt: "",
    }
  );
});

test("rejects image URLs outside the official Bluesky CDN", () => {
  assert.equal(
    imageFromPost({
      embed: {
        images: [{ fullsize: "https://example.com/grid.png", alt: "" }],
      },
    }),
    null
  );
});
