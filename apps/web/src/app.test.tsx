import { expect, it, vi } from "vitest";
import { App } from "./app";
import { LanguageProvider } from "./i18n";
import { ThemeProvider } from "./theme";
import { renderInteractive } from "./test-utils";

it.each(["/", "/#local", "/?demo=tides"])("opens the key screen at %s despite a legacy cache", path => {
  const cache = "mory.space.active.v1";
  const legacy = JSON.stringify({ repo: "sample/demo", html: "<html><body>legacy</body></html>", sha: "old" });
  history.replaceState(null, "", path);
  localStorage.setItem(cache, legacy);
  const view = renderInteractive(<LanguageProvider><ThemeProvider><App /></ThemeProvider></LanguageProvider>);
  try {
    expect(view.container.querySelector('[aria-label="Mory Key"]')).toBeTruthy();
    expect(view.container.querySelector("iframe")).toBeNull();
    expect(view.container.textContent).not.toMatch(/本地模式|Local mode/i);
    expect(localStorage.getItem(cache)).toBe(legacy);
  } finally {
    view.cleanup();
    localStorage.removeItem(cache);
    history.replaceState(null, "", "/");
  }
});

it.each(["mx1.test_case-1", "m1.example/demo:invalid"])("clears private fragments and only accepts encrypted values (%s)", async value => {
  history.replaceState(null, "", "/#k=" + value);
  const view = renderInteractive(<LanguageProvider><ThemeProvider><App /></ThemeProvider></LanguageProvider>);
  try {
    expect(location.hash).toBe("#key");
    await vi.waitFor(() => {
      const selector = value.startsWith("mx1.") ? '[aria-label="Key password"]' : '[role="alert"]';
      expect(view.container.querySelector(selector)).toBeTruthy();
    });
    expect(view.container.querySelector("iframe")).toBeNull();
  } finally {
    view.cleanup();
    history.replaceState(null, "", "/");
  }
});

it("allows switching away from a saved dark theme and remembers both choices",async()=>{
  localStorage.setItem("mory.theme","terminal");
  const view=renderInteractive(<LanguageProvider><ThemeProvider><App /></ThemeProvider></LanguageProvider>);
  try {
    expect(document.documentElement.style.colorScheme).toBe("dark");
    for(const [theme,scheme] of [["default","light"],["terminal","dark"]]){
      view.click(".theme-toggle");
      await vi.waitFor(()=>expect(document.documentElement.style.colorScheme).toBe(scheme));
      expect(localStorage.getItem("mory.theme")).toBe(theme);
    }
  } finally {
    view.cleanup();
    localStorage.removeItem("mory.theme");
  }
});
