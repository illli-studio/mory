import { strToU8, zipSync, unzipSync } from "fflate";

export type Files = Map<string,Uint8Array>;
export type Entry = {path:string; type:string; mode:string; sha:string};
export type Page = {html:string; sha:string; files:Files; versions:Map<string,string>};
export const entry = "space.html";
const mime: Record<string,string> = {
  html:"text/html", js:"text/javascript", mjs:"text/javascript", css:"text/css",
  json:"application/json", wasm:"application/wasm", svg:"image/svg+xml", png:"image/png",
  jpg:"image/jpeg", jpeg:"image/jpeg", webp:"image/webp", avif:"image/avif", gif:"image/gif",
  ico:"image/x-icon", woff:"font/woff", woff2:"font/woff2", ttf:"font/ttf", otf:"font/otf",
  mp3:"audio/mpeg", ogg:"audio/ogg", wav:"audio/wav", mp4:"video/mp4", webm:"video/webm",
  txt:"text/plain", csv:"text/csv", webmanifest:"application/manifest+json"
};
export function mediaType(path:string) {
  return mime[path.split(".").pop()!.toLowerCase()] || "application/octet-stream";
}
export function allowed(path:string) {
  if(!path || /[\\?#:\x00-\x1f]/.test(path) || path.split("/").some(p=>!p || p.startsWith(".") || p==="node_modules"))return false;
  if(path===entry)return true;
  // Only public-facing files belong in the sandbox or a downloadable project.
  if(/^(?:memories(?:[./-]|$)|chunks\/|backups?\/|space\.json$)/i.test(path))return false;
  return /\.(css|m?js|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp3|ogg|wav|mp4|webm|wasm)$/i.test(path)
    || /^assets\/.+\.(json|csv|txt|webmanifest)$/i.test(path);
}
export function manifest(tree:{tree:Entry[];truncated?:boolean}){
  if(tree.truncated)throw Error("tree");
  const result=new Map<string,string>();
  for(const item of tree.tree){
    if(item.type!=="blob" || !/^100(644|755)$/.test(item.mode) || !item.path.startsWith("mory/"))continue;
    const path=item.path.slice(5);
    if(allowed(path))result.set(path,item.sha);
  }
  if(!result.has(entry))throw Error("page");
  return result;
}
export async function revision(versions:Map<string,string>){
  if(versions.size===1)return versions.get(entry)!;
  const data=JSON.stringify([...versions].sort(([a],[b])=>a<b?-1:a>b?1:0));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data))),
    n=>n.toString(16).padStart(2,"0")).join("");
}
export function encode(bytes:Uint8Array){
  let value="";
  for(let i=0;i<bytes.length;i+=8192)value+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(value);
}
export function source(files:Files){
  const html=new TextDecoder("utf-8",{fatal:true}).decode(files.get(entry));
  if(!/<body\b/i.test(html)||!/<\/html>/i.test(html))throw Error("page");
  return html;
}
export function marker(sha:string){return "<!-- mory-base: "+sha+" -->";}
export function exportZip(page:Page){
  const parts=Object.fromEntries(page.files);
  parts[entry]=strToU8(source(page.files)+"\n"+marker(page.sha));
  return zipSync(parts,{level:1});
}
export function readUpload(bytes:Uint8Array,zip:boolean,sha:string){
  const files:Files=new Map();
  if(zip){
    const archive=unzipSync(bytes,{filter:file=>{
      if(file.name.endsWith("/"))return false;
      if(!allowed(file.name))throw Error("path");
      return true;
    }});
    for(const [path,contents] of Object.entries(archive))files.set(path,contents);
  }else files.set(entry,bytes);
  if(!files.has(entry))throw Error("page");
  const html=source(files);
  if(!html.includes(marker(sha)))throw Error("stale");
  files.set(entry,strToU8(html.replace("\n"+marker(sha),"").replace(marker(sha),"")));
  source(files);
  return files;
}
