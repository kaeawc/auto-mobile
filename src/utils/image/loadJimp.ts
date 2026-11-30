/**
 * Jimp decides at module evaluation whether it runs in a web worker
 * (`typeof self !== "undefined" && self.document === undefined`). Bun defines
 * `self`, so Jimp takes the worker branch: `loadFont` fetches the font and then
 * reads each page through `Jimp.read("file:///...")`, which Jimp reads as a
 * missing path. With `self` hidden while Jimp evaluates, Jimp reads fonts from disk.
 */
async function importWithoutWorkerGlobal<T>(load: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "self");
  if (!descriptor?.configurable) {
    return load();
  }
  delete (globalThis as { self?: unknown }).self;
  try {
    return await load();
  } finally {
    Object.defineProperty(globalThis, "self", descriptor);
  }
}

/** Lazy, memoized loader for a Jimp constructor without the WebP WASM plugin. */
async function buildJimp() {
  const [{ createJimp }, { defaultFormats, defaultPlugins }] = await importWithoutWorkerGlobal(() =>
    Promise.all([import("@jimp/core"), import("jimp")]),
  );
  return createJimp({ formats: defaultFormats, plugins: defaultPlugins });
}

export type JimpConstructor = Awaited<ReturnType<typeof buildJimp>>;

let jimpPromise: Promise<JimpConstructor> | undefined;

export async function loadJimp(): Promise<JimpConstructor> {
  jimpPromise ??= buildJimp();
  return jimpPromise;
}
