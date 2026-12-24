import "server-only";

/** The photo made small enough for the box it is shown in (`px` = its longest side). Every byte sent is paid for, and a phone photo is 1 to 5 MB. Anything that is not an ordinary photo, or cannot be read, goes out as it came. */
export async function shrink(res: Response, px: number): Promise<Response> {
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !/^image\/(jpe?g|png|webp)\b/.test(type)) return res;
  const original = Buffer.from(await res.arrayBuffer());
  const { default: sharp } = await import("sharp");
  const small = await sharp(original).rotate().resize(px, px, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer().catch(() => null);
  const best = small && small.length < original.length ? { bytes: small, type: "image/webp" } : { bytes: original, type };
  return new Response(new Uint8Array(best.bytes), { headers: { "Content-Type": best.type } });
}
