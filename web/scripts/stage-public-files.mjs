#!/usr/bin/env node
import { copyFile, link, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { collectPastExams } from "./upload-past-exams.mjs";
import { storageFileKind } from "../lib/storageProxy.ts";

const { values } = parseArgs({
  options: {
    "past-exams": { type: "string" },
    "attachments-posts": { type: "string" },
    out: { type: "string" },
    target: { type: "string", default: "pages" },
  },
});
if (!values.out || !values["past-exams"]) {
  throw new Error("Usage: node scripts/stage-public-files.mjs --past-exams <folder> --out <new folder> [--target pages|vercel] [--attachments-posts <public export named posts>]");
}
if (values.target !== "pages" && values.target !== "vercel") throw new Error("Target must be pages or vercel.");

const destination = resolve(values.out);
const assetRoot = values.target === "vercel" ? join(destination, "public") : destination;
const pastExams = await collectPastExams(resolve(values["past-exams"]));
if (!pastExams.length) throw new Error("No past exam files found.");

const files = new Map();
const downloads = new Map();
for (const { localPath, path, filename, size } of pastExams) {
  if (!storageFileKind("past-exams", path) || /[/\\]/.test(filename)) throw new Error(`Invalid public file: ${filename}`);
  const key = `past-exams/${path}`;
  files.set(key, { localPath, size });
  downloads.set(`past-exams/download/${path}/${filename}`, key);
}

if (values["attachments-posts"]) {
  const posts = resolve(values["attachments-posts"]);
  if (basename(posts) !== "posts") throw new Error("Pass only the explicitly exported public posts directory.");
  for (const entry of await readdir(posts, { withFileTypes: true })) {
    const file = `posts/${entry.name}`;
    if (!entry.isFile() || !storageFileKind("attachments", file)) {
      throw new Error(`Unsupported public attachment: ${entry.name}`);
    }
    const localPath = join(posts, entry.name);
    files.set(`attachments/${file}`, { localPath, size: (await stat(localPath)).size });
  }
}

// This Vercel target is deployed through a personal Git repository, not the CLI upload.
const maxFileBytes = (values.target === "pages" ? 25 : 100) * 1024 * 1024;
let totalBytes = 0;
for (const [path, item] of files) {
  if (item.size > maxFileBytes) throw new Error(`File exceeds the ${maxFileBytes / 1024 ** 2} MiB import limit: ${path}`);
  totalBytes += item.size;
}
if (values.target === "pages" && files.size + downloads.size + 3 > 20_000) {
  throw new Error("Cloudflare Pages limit of 20,000 entries exceeded.");
}
await mkdir(destination); // Fail if the destination already exists. A previous release is never overwritten.
for (const [path, item] of files) {
  const target = join(assetRoot, path);
  await mkdir(resolve(target, ".."), { recursive: true });
  await copyFile(item.localPath, target);
}
for (const [path, original] of downloads) {
  const target = join(assetRoot, path);
  await mkdir(resolve(target, ".."), { recursive: true });
  await link(join(assetRoot, original), target);
}
const index = pastExams.map(({ localPath: _localPath, ...file }) => file);
await writeFile(join(assetRoot, "past-exams", "index.json"), JSON.stringify({ items: index }) + "\n");
await writeFile(join(assetRoot, "404.html"), "<!doctype html><meta charset=utf-8><title>파일 없음</title><p>파일을 찾을 수 없습니다.</p>\n");
if (values.target === "vercel") {
  const config = {
    $schema: "https://openapi.vercel.sh/vercel.json",
    framework: null,
    buildCommand: "",
    outputDirectory: "public",
    headers: [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/attachments/posts/:path*",
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      },
      {
        source: "/past-exams/download/:path*",
        headers: [{ key: "Content-Disposition", value: "attachment" }],
      },
    ],
  };
  await writeFile(join(destination, "vercel.json"), JSON.stringify(config, null, 2) + "\n");
  if (totalBytes > 100_000_000) {
    console.log("Over the Vercel Hobby CLI upload limit. Import the static folder through a personal Git repository.");
  }
} else {
  await writeFile(join(destination, "_headers"), [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  X-Robots-Tag: noindex, nofollow",
    "/attachments/posts/*",
    "  Access-Control-Allow-Origin: *",
    "/past-exams/download/*",
    "  Content-Disposition: attachment",
    "",
  ].join("\n"));
}
console.log(`${pastExams.length} past exam records, ${files.size} public files and ${downloads.size} download paths staged at ${destination}`);
