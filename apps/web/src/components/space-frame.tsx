import { useEffect, useRef } from "react";
import { createMemory, type MemoryObject } from "@mory/memory-core";
import type { KeySession } from "../mory-key";

type Payload = Record<string, unknown>;

async function dispatch(action: string, data: Payload, session: KeySession) {
  if (session.publicAccess && !["stats","list","search","get"].includes(action)) throw Error("Read-only public space");
  const { memories } = session;
  if (action === "stats") return { stats: session.stats };
  if (action === "list" || action === "search") {
    const query = String(data.query ?? data.q ?? "").trim();
    const limit = Math.max(1, Math.min(100, Number(data.limit) || 50));
    const offset = Math.max(0, Number(data.offset) || 0);
    const kind = String(data.kind || "");
    const tag = String(data.tag || "");
    const rows = memories.filter(m => (!kind || m.kind === kind) && (!tag || m.tags.includes(tag)) &&
      [m.payload.title, m.payload.content, ...m.tags].join(" ").toLowerCase().includes(query.toLowerCase()));
    if (data.sortBy === "score") rows.sort((a,b) => b.score - a.score);
    return { memories: rows.slice(offset, offset + limit), total: rows.length };
  }
  const tags = Array.isArray(data.tags) ? data.tags.filter((v): v is string => typeof v === "string") : undefined;
  const fields = data.metadata && typeof data.metadata === "object" ? data.metadata as MemoryObject["fields"] : undefined;
  if (action === "remember") {
    const content = String(data.text ?? "").trim();
    if (!content) throw Error("Memory text is required");
    const title = String(data.title || content.slice(0,80)).trim();
    return session.add({ title, content, tags, fields, source: "manual", kind: (data.kind || "note") as MemoryObject["kind"],
      url: typeof data.url === "string" ? data.url : undefined, isPrivate: Boolean(data.isPrivate) });
  }
  const id = String(data.id || "");
  if (!id) throw Error("Missing memory id");
  const item = memories.find(m => m.id === id);
  if (!item) throw Error("Memory not found");
  if (action === "get") return item;
  if (action === "forget") {
    await session.remove(id);
    return { success: true };
  }
  if (action !== "update") throw Error("Unknown SDK action");
  const content = String(data.text ?? data.content ?? item.payload.content).trim();
  if (!content) throw Error("Memory text is required");
  const changed = await createMemory({ content, title: String(data.title ?? item.payload.title),
    source: item.source, kind: item.kind, fields: fields ?? item.fields, url: String(data.url ?? item.payload.url ?? "") });
  const next = { ...item, payload: changed.payload, preview: changed.preview, contentHash: changed.contentHash,
    fields: changed.fields, tags: tags ?? item.tags, updatedAt: new Date().toISOString() };
  await session.update(next);
  return next;
}

type FrameHost = { html: string; markDirty: (dirty:boolean)=>void; exit:()=>void; check:()=>Promise<void> };
export function SpaceFrame({host,session}:{host: FrameHost; session: KeySession}) {
  const current = useRef(host);
  current.current = host;
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.source === frame.current?.contentWindow && e.data?.type === "mory:exitSpace") current.current.exit();
    }
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      port.current?.close();
    };
  }, []);
  function connect() {
    const target = frame.current?.contentWindow;
    if (!target) return;
    port.current?.close();
    const {port1, port2} = new MessageChannel();
    port.current = port1;
    port1.onmessage = async event => {
      const { id, action, payload } = event.data || {};
      if (!id || !action) return;
      try {
        if (action === "dirty") current.current.markDirty(Boolean(payload?.value));
        else if (action === "pullSpace" && !session.publicAccess) await current.current.check();
        else if (action === "pushSpace") throw Error("Publish changes through GitHub");
        else {
          port1.postMessage({ id, payload: await dispatch(action, payload || {}, session) });
          return;
        }
        port1.postMessage({ id, payload: { success: true } });
      } catch (error) {
        port1.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
      }
    };
    target.postMessage({ type: "mory:init" }, "*", [port2]);
  }
  const policy = "default-src 'none'; script-src 'unsafe-inline' data: " + location.origin + "/mory-sdk.js; style-src 'unsafe-inline' data:; connect-src data:; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
  const documentHtml = '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    host.html.replace(/^\s*<!doctype html>/i, "");
  return <iframe title="mory space" ref={frame} className="space-frame" sandbox="allow-scripts allow-downloads allow-forms"
    srcDoc={documentHtml} onLoad={connect} />;
}
