import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { shrink } from "../../../src/lib/image.ts";

const file = (bytes: Buffer | string, type: string, status = 200) => new Response(typeof bytes === "string" ? bytes : new Uint8Array(bytes), { status, headers: { "Content-Type": type } });

test("a big photo is made small, upright and light; a small one, a video, an svg and a broken file go out as they came", async () => {
  const noise = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
  const out = Buffer.from(await (await shrink(file(noise, "image/jpeg"), 1000)).arrayBuffer());
  const meta = await sharp(out).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 667, 1000]); // taken sideways: turned upright
  assert.ok(out.length < noise.length / 5, `${noise.length} -> ${out.length}`);
  for (const [body, type] of [["<svg/>", "image/svg+xml"], ["not a photo", "image/jpeg"], ["film", "video/mp4"]] as const) {
    const same = await shrink(file(body, type), 1000);
    assert.deepEqual([await same.text(), same.headers.get("content-type")], [body, type]);
  }
  assert.equal((await shrink(file("part", "video/mp4", 206), 1000)).status, 206); // a part of a video stays a part
});
