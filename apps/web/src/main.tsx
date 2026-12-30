import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { LanguageProvider } from "./i18n";
import { ThemeProvider } from "./theme";
import homeCss from "./components/key-home.css?inline";
import themeCss from "./styles.css?inline";

// Ship the shell and its styles together so a missing CSS request cannot break sign-in.
const styles = document.createElement("style");
styles.id = "mory-shell-styles";
styles.textContent = homeCss + "\n" + themeCss;
document.head.appendChild(styles);
if (import.meta.hot) import.meta.hot.dispose(() => styles.remove());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LanguageProvider><ThemeProvider><App /></ThemeProvider></LanguageProvider>
  </StrictMode>,
);
