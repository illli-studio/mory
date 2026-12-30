import { describe, expect, it } from "vitest";
import { CHUNK_THRESHOLD, chunkPathForIndex, defaultSyncEnvelope } from "./github-sync";

describe("github chunk helpers", () => {
  it("derives numbered chunk paths", () => {
    expect(chunkPathForIndex("mory/memories.json", 1)).toBe("mory/memories-00001.json");
    expect(chunkPathForIndex("mory/memories.json", 42)).toBe("mory/memories-00042.json");
  });

  it("keeps single-file envelope for small repos", () => {
    const envelope = defaultSyncEnvelope([], ["t1"]);
    expect(envelope.chunked).toBeUndefined();
    expect(envelope.tombstones).toEqual(["t1"]);
    expect(CHUNK_THRESHOLD).toBeGreaterThan(0);
  });
});
