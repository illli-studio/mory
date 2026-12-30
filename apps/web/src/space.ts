export function repository(value: string) {
  const path = value.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/, "");
  return /^[\w-]+\/[\w.-]+$/.test(path) && !path.endsWith("/.") && !path.endsWith("/..") ? path : "";
}

export function decodePage(content: string) {
  const html = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(content), c => c.charCodeAt(0)));
  if (!/<body[\s>]/i.test(html) || !/<\/html>/i.test(html)) throw Error("Invalid mory/space.html");
  return html;
}
