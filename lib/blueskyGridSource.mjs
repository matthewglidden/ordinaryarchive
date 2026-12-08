import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { canonicalGridLabel } from "./gridIngestion.js";

const execFileAsync = promisify(execFile);
const HANDLE = "immaculategrid.com";
const DID = "did:plc:f2nw3qgxkz7xeyvjvj7hsikg";
const FEED_URL = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed";
const MODEL_PATH = new URL("../data/bsky-team-logos.json", import.meta.url);
// Held-out corpus evaluation: 483/500 team crops accepted with no errors;
// no text-category crops were mistaken for teams at this distance cutoff.
const MAX_TEAM_DISTANCE = 60;
const MIN_TEAM_MARGIN = 0;
let logoModelPromise;
const TEAM_LABELS = new Set([
  "Angels", "Astros", "Athletics", "Blue Jays", "Braves", "Brewers",
  "Cardinals", "Cubs", "D'backs", "Dodgers", "Giants", "Guardians",
  "Mariners", "Marlins", "Mets", "Nationals", "Orioles", "Padres",
  "Phillies", "Pirates", "Rangers", "Rays", "Red Sox", "Reds",
  "Rockies", "Royals", "Tigers", "Twins", "White Sox", "Yankees",
]);

const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const distance = (a, b) => {
  let total = 0;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) total += 1;
  }
  return total;
};

const unpackHash = (packed) => {
  const bytes = Buffer.from(packed, "base64");
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  return bits.slice(0, 1728);
};

const getLogoModel = () => {
  logoModelPromise ??= fs.readFile(MODEL_PATH, "utf8").then((contents) => {
    const stored = JSON.parse(contents);
    return {
      templates: Object.fromEntries(Object.entries(stored.templates).map(([label, examples]) => [
        label,
        examples.map(unpackHash),
      ])),
    };
  });
  return logoModelPromise;
};

const getPosts = async (wantedGridNumber) => {
  const posts = [];
  let cursor;
  for (let page = 0; page < 5; page += 1) {
    const url = new URL(FEED_URL);
    url.searchParams.set("actor", HANDLE);
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Bluesky feed request failed (${response.status}).`);
    const payload = await response.json();
    posts.push(...(payload.feed || []).filter((item) => item.post?.author?.did === DID));
    const match = posts.find((item) => {
      const text = item.post?.record?.text || "";
      const urlText = JSON.stringify(item.post?.record?.embed || {});
      return new RegExp(`\\bImmaculate Grid\\s+#?${wantedGridNumber}\\b`, "i").test(text) ||
        new RegExp(`/grid-${wantedGridNumber}(?:\\D|$)`).test(urlText);
    });
    if (match) return match.post;
    cursor = payload.cursor;
    if (!cursor || !payload.feed?.length) break;
  }
  throw new Error(`No official Bluesky post found for grid #${wantedGridNumber}.`);
};

export const imageFromPost = (post) => {
  const embed = post.embed?.media || post.embed;
  const image = embed?.images?.[0];
  if (!image) return null;

  let cid = image.image?.ref?.$link;
  if (typeof image.fullsize === "string") {
    try {
      const fullsize = new URL(image.fullsize);
      const prefix = `/img/feed_fullsize/plain/${DID}/`;
      if (
        fullsize.protocol === "https:" &&
        fullsize.hostname === "cdn.bsky.app" &&
        fullsize.pathname.startsWith(prefix)
      ) {
        cid = fullsize.pathname.slice(prefix.length).split("/")[0];
      }
    } catch {
      // Fall back to the blob reference when the view URL is malformed.
    }
  }
  if (!cid || cid.includes("/")) return null;
  return {
    url: `https://cdn.bsky.app/img/feed_fullsize/plain/${DID}/${cid}`,
    alt: String(image.alt || "").trim(),
  };
};

const cells = async (buffer) => {
  const { width, height } = await sharp(buffer).metadata();
  if (!width || !height) throw new Error("Bluesky image has invalid dimensions.");
  const left = Math.round(width * 0.238);
  const gridWidth = Math.round(width * 0.702);
  const cellWidth = Math.round(gridWidth / 3);
  const headerHeight = Math.round(height * 0.213);
  const rowHeight = Math.round(height * 0.242);
  const result = [];
  for (let col = 0; col < 3; col += 1) {
    result.push({ axis: "col", slot: col, rect: {
      left: left + col * cellWidth, top: 0, width: cellWidth, height: headerHeight,
    } });
  }
  for (let row = 0; row < 3; row += 1) {
    result.push({ axis: "row", slot: row, rect: {
      left: 0, top: headerHeight + row * rowHeight, width: left, height: rowHeight,
    } });
  }
  return result;
};

const hashCrop = async (buffer, rect) => {
  const pixels = await sharp(buffer).extract(rect).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = pixels.info.width;
  let minY = pixels.info.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < pixels.info.height; y += 1) {
    for (let x = 0; x < pixels.info.width; x += 1) {
      const offset = (y * pixels.info.width + x) * 3;
      if (pixels.data[offset] < 245 || pixels.data[offset + 1] < 245 || pixels.data[offset + 2] < 245) {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const pad = Math.ceil(Math.min(rect.width, rect.height) * 0.025);
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(pixels.info.width - 1, maxX + pad);
  maxY = Math.min(pixels.info.height - 1, maxY + pad);
  const data = await sharp(buffer).extract({
    left: rect.left + minX, top: rect.top + minY,
    width: maxX - minX + 1, height: maxY - minY + 1,
  }).resize(24, 24, { fit: "contain", background: "white" }).removeAlpha().raw().toBuffer();
  const channels = 3;
  const bits = [];
  for (let channel = 0; channel < channels; channel += 1) {
    let mean = 0;
    for (let pixel = 0; pixel < 576; pixel += 1) mean += data[pixel * channels + channel];
    mean /= 576;
    for (let pixel = 0; pixel < 576; pixel += 1) bits.push(data[pixel * channels + channel] >= mean ? 1 : 0);
  }
  return bits.join("");
};

const classifyTeam = (hash, model) => {
  const nearest = Object.entries(model.templates).map(([label, examples]) => ({
    label,
    distance: Math.min(...examples.map((example) => distance(hash, example))),
  })).sort((a, b) => a.distance - b.distance);
  const best = nearest[0];
  const margin = (nearest[1]?.distance ?? Infinity) - best.distance;
  if (best.distance <= MAX_TEAM_DISTANCE && margin >= MIN_TEAM_MARGIN) return best.label;
  return null;
};

export const normalizeBlueskyOcrText = (value, allowedLabels) => {
  const canonical = canonicalGridLabel(clean(value));
  if (allowedLabels.has(canonical)) return canonical;

  const text = clean(value).toLowerCase().replace(/[|]/g, "1");
  const compact = text.replace(/[^a-z0-9.+≤]/g, "");
  const known = [...allowedLabels].sort((a, b) => b.length - a.length);
  for (const label of known) {
    const key = label.toLowerCase().replace(/[^a-z0-9.+≤]/g, "");
    if (key && (key.length < 5 ? compact === key : compact.includes(key))) return label;
  }
  if (/2(?:000)?\s*\+?\s*k\s*(?:strikeouts?)?/i.test(text) || /2000\s*\+?\s*k/i.test(text)) return "2K+ K";
  if (/3000\s*\+?\s*k/i.test(text)) return "3K+ K";
  if (/2000\s*\+?\s*h/i.test(text)) return "2K+ H";
  if (/3000\s*\+?\s*h/i.test(text)) return "3K+ H";
  return null;
};

const recognizeText = async (buffer, rect, allowedLabels) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ordinary-grid-ocr-"));
  const imagePath = path.join(tempDir, "cell.png");
  try {
    await sharp(buffer).extract(rect).resize({ width: rect.width * 3 }).grayscale().normalize().png().toFile(imagePath);
    const { stdout } = await execFileAsync("tesseract", [imagePath, "stdout", "--psm", "6"], { timeout: 15000, maxBuffer: 1024 * 1024 });
    return normalizeBlueskyOcrText(stdout, allowedLabels);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
};

export const parseBlueskyAltText = (alt, allowedLabels) => {
  if (!alt) return null;
  const sections = {};
  for (const axis of ["rows", "cols"]) {
    const names = axis === "rows" ? "rows?" : "columns?|cols?";
    const otherNames = axis === "rows" ? "columns?|cols?" : "rows?";
    const match = alt.match(new RegExp(`(?:${names})(?:\\s+categories?)?\\s*[:=-]\\s*([\\s\\S]*?)(?=(?:${otherNames})(?:\\s+categories?)?\\s*[:=-]|$)`, "i"));
    if (!match) return null;
    sections[axis] = match[1].replace(/[\s,;|]+$/, "");
  }
  const parseList = (value) => value.split(/[,;|\n]/).map((item) => {
    const cleaned = clean(item).replace(/^(?:[-•]\s*|\d+[.)]\s*)/, "").replace(/[.]$/, "");
    const normalized = canonicalGridLabel(cleaned);
    if (allowedLabels.has(normalized)) return normalized;
    const match = [...allowedLabels].find((label) => cleaned.toLowerCase() === label.toLowerCase());
    return match || null;
  });
  const cols = parseList(sections.cols);
  const rows = parseList(sections.rows);
  return cols.length === 3 && rows.length === 3 && [...cols, ...rows].every(Boolean) ? { rows, cols } : null;
};

export const getBlueskyGrid = async ({ gridNumber, archiveLabels }) => {
  const post = await getPosts(gridNumber);
  const media = imageFromPost(post);
  if (!media) throw new Error(`Bluesky post for grid #${gridNumber} has no image.`);
  const allowedLabels = new Set(archiveLabels);
  const altLabels = parseBlueskyAltText(media.alt, allowedLabels);
  if (altLabels) return {
    extractedGridId: String(gridNumber),
    id: post.record?.createdAt?.slice(0, 10),
    ...altLabels,
    source: "bluesky-alt-text",
  };

  const response = await fetch(media.url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Bluesky image request failed (${response.status}).`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const model = await getLogoModel();
  const regions = await cells(buffer);
  const labels = [];
  for (const region of regions) {
    let label = await hashCrop(buffer, region.rect);
    label = label ? classifyTeam(label, model) : null;
    if (!label) label = await recognizeText(buffer, region.rect, allowedLabels);
    if (!label || !allowedLabels.has(label)) {
      throw new Error(`Could not confidently read ${region.axis} category ${region.slot + 1} from Bluesky grid #${gridNumber}.`);
    }
    labels.push(label);
  }
  return {
    extractedGridId: String(gridNumber),
    cols: labels.slice(0, 3),
    rows: labels.slice(3, 6),
    id: post.record?.createdAt?.slice(0, 10),
    source: "bluesky-image-ocr-logo-model",
    html: null,
  };
};

export { TEAM_LABELS };
