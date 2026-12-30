import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ReactElement } from "react";

/**
 * Lightweight interactive renderer for React 19.
 * Uses flushSync + discrete DOM events so we do not depend on Testing Library's
 * react-dom/test-utils act path (still awkward under React 19 production builds).
 */
export function renderInteractive(ui: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  flushSync(() => {
    root.render(ui);
  });

  return {
    container,
    rerender(next: ReactElement) {
      flushSync(() => {
        root.render(next);
      });
    },
    click(selectorOrEl: string | Element) {
      const el = typeof selectorOrEl === "string" ? container.querySelector(selectorOrEl) : selectorOrEl;
      if (!el) throw new Error(`click target not found: ${selectorOrEl}`);
      (el as HTMLElement).click();
      return el;
    },
    change(selectorOrEl: string | Element, value: string) {
      const el = typeof selectorOrEl === "string" ? container.querySelector(selectorOrEl) : selectorOrEl;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        throw new Error(`change target is not an input: ${selectorOrEl}`);
      }
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter?.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    },
    cleanup() {
      flushSync(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}
