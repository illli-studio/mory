import { useEffect } from "react";
import { KeyHome } from "./components/key-home";

export function App() {
  useEffect(() => {
    const navigate = () => { if (/^#(?:key$|k=|s=|edit=|create=)/.test(location.hash)) location.reload(); };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  return <KeyHome />;
}
