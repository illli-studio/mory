import { SYNC_SCHEMA_VERSION, computeStats, createMemory, type CreateMemoryInput, type MemoryObject } from "@mory/memory-core";
import { defaultSyncEnvelope } from "./github-sync";
import { allowed, encode, entry, manifest, revision, type Entry, type Files, type Page } from "./project";
import { MissingAsset, renderProject } from "./project-runtime";
import { repository } from "./space";

const utf8 = new TextEncoder();
const text = new TextDecoder("utf-8", {fatal:true});
const TOKEN_PREFIX = "github_pat_";
export const SESSION_KEY = "mory.key.tab.v1";
const MEMORY_PATH = "mory/memories.json";

function decode(value: string) {
  const raw=atob(value.replace(/-/g,"+").replace(/_/g,"/"));
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  return bytes;
}
export function makeKey(repo: string, token: string, publicEditor=false) {
  if (!repo || repository(repo)!==repo || !/^github_pat_[A-Za-z0-9_]{30,180}$/.test(token)) throw Error("format");
  return (publicEditor?"mp1.":"m1.") + repo + ":" + token.slice(TOKEN_PREFIX.length);
}
function parse(value: string) {
  if (value && repository(value)===value) return {repo:value,token:"",publicEditor:false};
  const parts = /^mp?1\.([\w.-]+\/[\w.-]+):([\w]+)$/.exec(value);
  if (!parts) throw Error("format");
  const token = TOKEN_PREFIX + parts[2];
  makeKey(parts[1],token);
  return { repo:parts[1], token, publicEditor:value.startsWith("mp1.") };
}
async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const source = await crypto.subtle.importKey("raw",utf8.encode(password),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},source,
    {name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
export async function protect(value: string, password: string) {
  parse(value);
  if (!password) return value;
  if (password.length<10) throw Error("password");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name:"AES-GCM",iv},await derive(password,salt),utf8.encode(value));
  return "mx1." + encode(new Uint8Array([...salt,...iv,...new Uint8Array(cipher)])).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
export async function unlock(value: string, password: string) {
  if (value.length>1024) throw Error("format");
  if (value.startsWith("mx1.")) {
    try {
      const bytes=decode(value.slice(4));
      const key=await derive(password,bytes.slice(0,16));
      value=text.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(16,28)},key,bytes.slice(28)));
    } catch { throw Error("decrypt"); }
  }
  parse(value);
  return value;
}

type Snapshot = { memories: MemoryObject[]; tombstones: string[]; sha?: string };
export class RateLimited extends Error {
  constructor(readonly resetAt:number){super("rateLimit")}
}

export class KeySession {
  readonly repo: string;
  readonly #token: string;
  readonly publicEditor:boolean;
  #resumeAt=0;
  #treeCache?:{path:string;etag:string;tree:{sha:string;tree:Entry[];truncated?:boolean}};
  #loadedTree="";
  get retryAt(){return this.#resumeAt}
  get readOnlyData(){return this.publicAccess||this.publicEditor}
  #snapshot: Snapshot = {memories:[], tombstones:[]};
  #queue: Promise<unknown> = Promise.resolve();
  #closed = false;
  #abort = new AbortController();
  page!: Page;
  constructor(value: string, appToken?:string) {
    const {repo,token,publicEditor}=parse(value);
    this.publicEditor=publicEditor;
    this.repo=repo;
    if(appToken && (token || !/^ghu_[a-zA-Z0-9_]+$/.test(appToken))) throw Error("auth");
    this.#token=appToken||token;
  }
  get publicAccess(){return this.#token==="";}
  get memories() { return this.#snapshot.memories; }
  get stats() { return computeStats(this.memories); }
  close() { this.#closed=true; this.#abort.abort(); }

  async #request(path: string, body?: object, method=body?"PUT":"GET") {
    if (this.#closed) throw Error("closed");
    if (body && this.publicAccess) throw Error("Read-only public space");
    if(Date.now()<this.#resumeAt)throw new RateLimited(this.#resumeAt);
    const conditional=path.startsWith("/git/trees/")&&!body&&path==="/git/trees/"+this.#branch+"?recursive=1";
    const cached=conditional&&this.#treeCache?.path===path?this.#treeCache:undefined;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    this.#abort.signal.addEventListener("abort",cancel);
    const timeout=setTimeout(cancel,90000);
    try {
      const response = await fetch("https://api.github.com/repos/"+this.repo+path,{
        headers:{...(cached?.etag?{"If-None-Match":cached.etag}:{}),...(this.publicAccess?{}:{Authorization:"Bearer "+this.#token}),Accept:"application/vnd.github+json",...(body?{"Content-Type":"application/json"}:{})},
        method,body:body?JSON.stringify(body):undefined,
        cache:"no-store",redirect:"error",credentials:"omit",
        signal:controller.signal
      });
      if(response.status===304 && cached)return cached.tree;
      if (response.status===404 && !body && path) return null;
      if(response.status===403||response.status===429){
        const retry=Number(response.headers.get("retry-after"));
        const reset=Number(response.headers.get("x-ratelimit-reset"))*1000;
        const info=await response.json().catch(()=>null);
        if(response.status===429||response.headers.get("x-ratelimit-remaining")==="0"||retry>0||/rate limit/i.test(info?.message??"")){
          const now=Date.now();
          this.#resumeAt=Math.max(this.#resumeAt,retry>0?now+retry*1000:reset>now?reset:now+60000);
          throw new RateLimited(this.#resumeAt);
        }
      }
      if (!response.ok) throw Error("GitHub HTTP "+response.status);
      const result=await response.json();
      if(conditional)this.#treeCache={path,etag:response.headers.get("etag")??"",tree:result};
      return result;
    } finally {
      clearTimeout(timeout);
      this.#abort.signal.removeEventListener("abort",cancel);
    }
  }
  #branch = "";
  async #verifyRepo() {
    const meta=await this.#request("");
    if (meta.private !== !this.readOnlyData || meta.full_name?.toLowerCase()!==this.repo.toLowerCase()) throw Error("private");
    if(this.publicEditor && meta.permissions?.push!==true)throw Error("editor");
    this.#branch=meta.default_branch.split("/").map(encodeURIComponent).join("/");
  }
  async #tree(ref:string){
    const result=await this.#request("/git/trees/"+ref+"?recursive=1");
    if(!result)throw Error("page");
    return {base:result.sha as string,versions:manifest(result)};
  }
  async #readPage(versions:Map<string,string>): Promise<Page> {
    const sha=await revision(versions);
    if(this.page?.sha===sha)return this.page;
    const files:Files=new Map();
    const queue=[...versions];
    const worker=async()=>{
      for(let item=queue.pop();item;item=queue.pop()){
        const [path,version]=item;
        const cached=this.page?.versions.get(path)===version?this.page.files.get(path):undefined;
        if(cached)files.set(path,cached);
        else {
          const blob=await this.#request("/git/blobs/"+version);
          if(blob?.encoding!=="base64" || blob.sha!==version)throw Error("asset");
          files.set(path,decode(blob.content));
        }
      }
    };
    await Promise.all(Array.from({length:Math.min(4,queue.length)},worker));
    const html=await renderProject(files);
    return this.page={sha,html,files,versions};
  }
  async #read(): Promise<Snapshot> {
    const file=await this.#request("/contents/"+MEMORY_PATH);
    if(!file) return {memories:[],tombstones:[]};
    if(!file.sha)throw Error("schema");
    const content=file.content || (await this.#request("/git/blobs/"+file.sha))?.content;
    if(!content)throw Error("schema");
    return this.#snapshotFromJson(text.decode(decode(content)),file.sha);
  }
  #snapshotFromJson(json:string,sha:string):Snapshot {
    const raw=JSON.parse(json);
    const rows=Array.isArray(raw)?raw:raw.memories;
    if((raw.schemaVersion!==undefined && raw.schemaVersion!==SYNC_SCHEMA_VERSION) || raw.chunked || !Array.isArray(rows) || rows.some(m=>!m?.id || typeof m.payload?.content!=="string" || !Array.isArray(m.tags))
      || (raw.tombstones!==undefined && !Array.isArray(raw.tombstones))) throw Error("schema");
    return {memories:this.readOnlyData ? rows.filter((m:MemoryObject)=>!m.isPrivate) : rows,tombstones:raw.tombstones??[],sha};
  }
  async #load(){
    try{
      // Refresh a connected space with one conditional tree request.
      const known=this.#branch;
      if(!known)await this.#verifyRepo();
      let tree=await this.#tree(this.#branch);
      if(known && tree.base && this.#loadedTree===tree.base && this.page)return this.page;
      if(known){
        await this.#verifyRepo();
        if(this.#branch!==known)tree=await this.#tree(this.#branch);
      }
      const [page,snapshot]=await Promise.all([this.#readPage(tree.versions),this.#read()]);
      this.#snapshot=snapshot;
      this.#loadedTree=tree.base;
      return page;
    }catch(error){
      if(!this.publicAccess || !(error instanceof RateLimited))throw error;
      this.#loadedTree="";
      return this.#publicFiles(error);
    }
  }

  // Only follow static dependencies of public spaces. Never send a key to the file host.
  async #publicFiles(limit:RateLimited):Promise<Page>{
    if(!this.publicAccess)throw limit;
    const get=async(path:string)=>{
      const response=await fetch("https://raw.githubusercontent.com/"+this.repo+"/HEAD/mory/"+path.split("/").map(encodeURIComponent).join("/"),{
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",
        signal:AbortSignal.any([this.#abort.signal,AbortSignal.timeout(30000)])
      });
      if(response.status===404)return null;
      if(!response.ok)throw limit;
      return new Uint8Array(await response.arrayBuffer());
    };
    const files:Files=new Map();
    const versions=new Map<string,string>();
    let name=entry;
    for(;;){
      if(!allowed(name)||files.has(name))throw Error("asset");
      const data=await get(name);
      if(!data)throw Error(name===entry?"publicMissing":"asset");
      files.set(name,data);
      versions.set(name,encode(new Uint8Array(await crypto.subtle.digest("SHA-256",data))));
      try{
        const html=await renderProject(files,true);
        const memory=await get("memories.json");
        this.#snapshot=memory?this.#snapshotFromJson(text.decode(memory),"public"):{memories:[],tombstones:[]};
        return this.page={html,files,versions,sha:await revision(versions)};
      }catch(error){
        if(!(error instanceof MissingAsset))throw error;
        name=error.path;
      }
    }
  }

  async open() {
    await this.#load();
    return this;
  }
  #serial<T>(work:()=>Promise<T>) {
    const op=this.#queue.then(work);
    this.#queue=op.catch(()=>{});
    return op;
  }
  refresh() { return this.#serial(()=>this.#load()); }
  publishPage(html:string,sha:string){
    return this.publishProject(new Map([[entry,utf8.encode(html)]]),sha);
  }
  publishProject(updates:Files,sha:string){
    if(this.publicAccess)return Promise.reject(Error("Read-only public space"));
    return this.#serial(async()=>{
      if(!sha || !updates.has(entry) || [...updates.keys()].some(path=>!allowed(path)))throw Error("path");
      if(this.page?.sha!==sha)throw Error("stale");
      const files=new Map([...this.page.files,...updates]);
      const html=await renderProject(files);
      await this.#verifyRepo();
      const ref=await this.#request("/git/ref/heads/"+this.#branch);
      const head=ref.object.sha;
      const {base,versions}=await this.#tree(head);
      if(await revision(versions)!==sha)throw Error("stale");
      const tree=[];
      for(const [path,bytes] of updates){
        const old=this.page.files.get(path);
        if(old?.length===bytes.length && old.every((v,i)=>v===bytes[i]))continue;
        const blob=await this.#request("/git/blobs",{content:encode(bytes),encoding:"base64"},"POST");
        tree.push({path:"mory/"+path,mode:"100644",type:"blob",sha:blob.sha});
        versions.set(path,blob.sha);
      }
      if(!tree.length)return this.page;
      const next=await this.#request("/git/trees",{base_tree:base,tree},"POST");
      const commit=await this.#request("/git/commits",{message:"Update Mory space",tree:next.sha,parents:[head]},"POST");
      await this.#request("/git/refs/heads/"+this.#branch,{sha:commit.sha,force:false},"PATCH");
      this.#loadedTree="";
      return this.page={html,sha:await revision(versions),versions,files};
    });
  }
  #commit(change:(next:Snapshot)=>void) {
    if(this.readOnlyData) return Promise.reject(Error("Read-only public space"));
    return this.#serial(async()=>{
      await this.#verifyRepo();
      const next=await this.#read();
      if(this.#snapshot.sha && !next.sha) throw Error("Missing remote memory file. Reopen the space.");
      change(next);
      const bytes=utf8.encode(JSON.stringify(defaultSyncEnvelope(next.memories,next.tombstones)));
      const result=await this.#request("/contents/"+MEMORY_PATH,{
        message:"sync: update Mory memories",content:encode(bytes),sha:next.sha
      });
      this.#loadedTree="";
      this.#snapshot={...next,sha:result.content.sha};
    });
  }
  async add(input:CreateMemoryInput) {
    const memory=await createMemory(input);
    await this.#commit(next=>{
      if(next.memories.some(m=>m.contentHash===memory.contentHash)) throw Error("Duplicate memory");
      next.memories.unshift(memory);
    });
    return memory;
  }
  #modify(id:string, replacement?:MemoryObject) {
    const original=this.memories.find(m=>m.id===id);
    return this.#commit(next=>{
      const index=next.memories.findIndex(m=>m.id===id);
      if(!original || index<0 || JSON.stringify(next.memories[index])!==JSON.stringify(original))
        throw Error("Memory changed on another device. Reload before editing.");
      if(replacement) next.memories[index]=replacement;
      else { next.memories.splice(index,1); next.tombstones.push(id); }
    });
  }
  update(m:MemoryObject) { return this.#modify(m.id,m); }
  remove(id:string) { return this.#modify(id); }
}
