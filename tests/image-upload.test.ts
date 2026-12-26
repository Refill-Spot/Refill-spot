import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { shrinkImageForUpload } from "../lib/image-upload";

const MB = 1024 * 1024;
const photo = (bytes: number, name = "photo.heic.png") =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

// Only the browser's decoder and canvas are replaced.
function installCanvas(
  t: TestContext,
  size: { width: number; height: number },
  encodedBytes: (longSide: number) => number,
) {
  const sides: Array<[number, number]> = [];
  let closed = 0;
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ ...size, close: () => closed++ }),
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillRect() {}, drawImage() {} }),
        toBlob(done: (blob: Blob) => void, type: string) {
          sides.push([this.width, this.height]);
          done(
            new Blob(
              [new Uint8Array(encodedBytes(Math.max(this.width, this.height)))],
              { type },
            ),
          );
        },
      }),
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "createImageBitmap");
    Reflect.deleteProperty(globalThis, "document");
  });
  return { sides, closed: () => closed };
}

test("photos that fit in one request are sent unchanged", async () => {
  const file = photo(4 * MB);
  assert.equal(await shrinkImageForUpload(file), file);
});

test("a larger photo is reduced step by step until it fits, keeping its proportions", async (t) => {
  const canvas = installCanvas(t, { width: 8000, height: 4000 }, (side) =>
    side > 2000 ? 5 * MB : 2 * MB,
  );
  const result = await shrinkImageForUpload(photo(4 * MB + 1));
  assert.deepEqual(canvas.sides, [
    [2560, 1280],
    [1920, 960],
  ]);
  assert.equal(result.size, 2 * MB);
  assert.equal(result.type, "image/jpeg");
  assert.equal(result.name, "photo.heic.jpg");
  assert.equal(canvas.closed(), 1);
});

test("a photo that cannot be read or reduced asks for a smaller one", async (t) => {
  const canvas = installCanvas(t, { width: 100, height: 100 }, () => 5 * MB);
  await assert.rejects(
    shrinkImageForUpload(photo(5 * MB)),
    /4MB보다 작은 사진/,
  );
  assert.equal(canvas.closed(), 1);
  Object.assign(globalThis, {
    createImageBitmap: async () => {
      throw new Error("private decoder detail");
    },
  });
  await assert.rejects(
    shrinkImageForUpload(photo(5 * MB)),
    /4MB보다 작은 사진/,
  );
});
