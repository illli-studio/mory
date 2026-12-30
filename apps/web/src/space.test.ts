import { describe, expect, it } from "vitest";
import { decodePage, repository } from "./space";

describe("Personal spaces", () => {
  it("accepts only GitHub repository paths", () => {
    expect(repository("https://github.com/me/journal.git")).toBe("me/journal");
    expect(repository("https://example.com/me/journal")).toBe("");
    expect(repository("me/../secrets")).toBe("");
    expect(repository("me/..")).toBe("");
  });

  it("rejects empty or truncated releases", () => {
    expect(() => decodePage(btoa("<html><body>broken"))).toThrow();
    expect(() => decodePage("")).toThrow();
  });
});
