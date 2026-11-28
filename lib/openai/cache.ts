// Disk cache for deterministic (temperature 0) calls: same model + same
// request → same stored answer, at no cost.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type CachedAnswer = {
  text: string;
  model: string;
  created_at: string;
};

export function cacheKey(request: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

export function readCache(dir: string, key: string): CachedAnswer | null {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as CachedAnswer;
  } catch {
    return null;
  }
}

export function writeCache(dir: string, key: string, answer: CachedAnswer): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(answer));
}
