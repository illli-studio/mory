import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

export type Language = "en" | "zh";

type LanguageContextValue = { language: Language; setLanguage: (language: Language) => void };
const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(loadLanguage);
  const setLanguage = (next: Language) => {
    try { localStorage.setItem("mory.language", next); } catch { /* preference storage is optional */ }
    setLanguageState(next);
  };
  const value = useMemo(() => ({ language, setLanguage }), [language]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

function loadLanguage(): Language {
  try {
    const saved = localStorage.getItem("mory.language");
    if (saved === "zh" || saved === "en") return saved;

    // Respect the browser's language only for the first visit. Once the user
    // changes the setting, the explicit preference above remains authoritative.
    const browserLanguages = navigator.languages?.length ? navigator.languages : [navigator.language];
    return browserLanguages.some((language) => /^zh(?:-|$)/i.test(language)) ? "zh" : "en";
  } catch {
    return "en";
  }
}

export function useLanguage() {
  const value = useContext(LanguageContext);
  if (!value) throw new Error("useLanguage must be used inside LanguageProvider");
  return value;
}
