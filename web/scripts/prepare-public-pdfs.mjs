// Run from web with node --env-file=.env.local. Read-only against Storage.
// Only stage publicly readable post PDFs, never verification or knowledge uploads.
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: { out, local, fetchMissing } } = parseArgs({ options: {
  out: { type: "string" }, local: { type: "string", multiple: true, default: [] },
  fetchMissing: { type: "boolean" },
}});
if (!out) throw Error("Specify --out <new directory> [--local <PDF directory>] [--fetchMissing]");
const base = process.env.SUPABASE_URL;
const client = createClient(base, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const { data, error } = await client.storage.from("attachments").list("posts", { limit: 1000 });
if (error) throw error;
if (data.length >= 1000) throw Error("Incomplete listing. Paginate before staging.");
const files = data.filter(f => /\.pdf$/i.test(f.name));
if (!files.length) throw Error("No PDFs found");
const sizes = new Set();
for (const f of files) {
  if (!/^[\w.-]+\.pdf$/i.test(f.name) || !Number.isSafeInteger(f.metadata?.size) ||
      f.metadata.size <= 0 || !/^"[a-f0-9]{32}(-[0-9]+)?"$/i.test(f.metadata.eTag)) throw Error("Check metadata for "+f.name);
  sizes.add(f.metadata.size);
}
const digest = bytes => '"'+createHash("md5").update(bytes).digest("hex")+'"';
function multipart(bytes) {
  const parts = [];
  const size = 5 * 1024 * 1024;
  for (let i=0; i<bytes.length; i+=size)
    parts.push(createHash("md5").update(bytes.subarray(i,i+size)).digest());
  return digest(Buffer.concat(parts)).slice(0,-1)+"-"+parts.length+'"';
}
const matches = new Map();
async function scan(dir) {
  for (const entry of await readdir(dir, { withFileTypes:true })) {
    const path = join(dir,entry.name);
    if (entry.isDirectory()) await scan(path);
    if (entry.isFile() && /\.pdf$/i.test(entry.name) && sizes.has((await stat(path)).size))
      {
        const bytes = await readFile(path);
        matches.set(digest(bytes), path);
        matches.set(multipart(bytes), path);
      }
  }
}
for (const dir of local) await scan(dir);
await mkdir(out, { mode: 0o700 });
await mkdir(join(out,"posts"));
let downloaded = 0, missing = 0, bytesMissing = 0;
for (const { name, metadata } of files) {
  const path = matches.get(metadata.eTag);
  if (!path && !fetchMissing) { missing++; bytesMissing += metadata.size; continue; }
  const url = new URL("/storage/v1/object/public/attachments/posts/"+name,base);
  const response = await fetch(url,{method:path ? "HEAD":"GET",redirect:"error",signal:AbortSignal.timeout(30000)});
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "application/pdf")
    throw Error("Public PDF unavailable: "+name);
  const bytes = path ? await readFile(path) : Buffer.from(await response.arrayBuffer());
  if (bytes.length !== metadata.size || (digest(bytes) !== metadata.eTag && multipart(bytes) !== metadata.eTag) || bytes.subarray(0,5).toString() !== "%PDF-")
    throw Error("PDF mismatch: "+name);
  await writeFile(join(out,"posts",name),bytes,{flag:"wx"});
  if (!path) downloaded += bytes.length;
}
console.log({total: files.length, staged: files.length-missing, downloaded, missing, bytesMissing});
if (missing) process.exitCode = 2;
