// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { KeySession, makeKey, protect, unlock } from "./mory-key";
function fixture(sha:string){
  return Response.json({sha:"base",tree:[{path:"mory/space.html",type:"blob",mode:"100644",sha}]});
}
function blob(sha:string,value:string){
  return Response.json({sha,encoding:"base64",content:btoa(value)});
}
const token="github_pat_"+"a".repeat(82);
const key=makeKey("me/one",token);
afterEach(()=>vi.unstubAllGlobals());

it("round-trips a compact key and rejects malformed paths",async()=>{
  expect(await unlock(key,"")).toBe(key);
  expect(key.length).toBeLessThan(100);
  expect(()=>makeKey("me/..",token)).toThrow();
  expect(()=>makeKey("me/one","ghp_abc")).toThrow();
  await expect(unlock("not-a-key","")).rejects.toThrow();
});
it("uses a fresh salt and IV and rejects incorrect passwords",async()=>{
  const pass="test-password";
  const protectedKey=await protect(key,pass);
  expect(protectedKey).not.toBe(await protect(key,pass));
  expect(await unlock(protectedKey,pass)).toBe(key);
  await expect(unlock(protectedKey,"wrong")).rejects.toThrow("decrypt");
});
it("refuses a public repository before fetching any contents",async()=>{
  const request=vi.fn(async()=>Response.json({private:false,full_name:"me/one"}));
  vi.stubGlobal("fetch",request);
  await expect(new KeySession(key).open()).rejects.toThrow("private");
  expect(request).toHaveBeenCalledTimes(1);
});
it("isolates repositories and does not report failed writes as saved",async()=>{
  const files=new Map<string,{content:string;sha:string}>();
  let conflict=false;
  vi.stubGlobal("fetch",async (url:string, init:RequestInit)=>{
    const path=new URL(url).pathname.split("/").slice(2);
    const repo=path.slice(0,2).join("/");
    if(path.length===2)return Response.json({private:true,full_name:repo,default_branch:"main"});
    if(url.includes("/git/trees/main"))return fixture("v1");
    if(url.endsWith("/git/blobs/v1"))return blob("v1","<html><body>ok</body></html>");
    expect(url.endsWith("mory/memories.json")).toBe(true);
    if(init.method==="PUT"){
      if(conflict)return new Response("",{status:409});
      const body=JSON.parse(String(init.body));
      expect(body.sha).toBe(files.get(repo)?.sha);
      const file={content:body.content,sha:crypto.randomUUID()};
      files.set(repo,file);
      return Response.json({content:file});
    }
    return files.has(repo)?Response.json(files.get(repo)):new Response(null,{status:404});
  });
  const one=await new KeySession(key).open();
  await one.add({title:"A",content:"只有一个空间"});
  const two=await new KeySession(makeKey("me/two",token)).open();
  expect(two.memories).toEqual([]);
  const copy=await new KeySession(key).open();
  expect(copy.memories).toEqual(one.memories);
  conflict=true;
  await expect(copy.remove(copy.memories[0].id)).rejects.toThrow("409");
  expect(copy.memories).toHaveLength(1);
  copy.close();
  await expect(copy.refresh()).rejects.toThrow("closed");
});

it("publishes a large project atomically and checks the remote revision before writing",async()=>{
  const html="<html><body>new</body></html>";
  const original=html+" ".repeat(1_100_000);
  const writes:string[]=[];
  let conflict=false;
  vi.stubGlobal("fetch",async (url:string,init:RequestInit)=>{
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer "+token);
    const path=new URL(url).pathname.slice("/repos/me/one".length);
    if(!path)return Response.json({private:true,full_name:"me/one",default_branch:"dev"});
    if(path==="/contents/mory/memories.json")return new Response(null,{status:404});
    if(path.startsWith("/git/trees/"))return fixture(conflict?"other":"original");
    if(path==="/git/blobs/original")return blob("original",original);
    if(path==="/git/ref/heads/dev")return Response.json({object:{sha:"head"}});
    const body=JSON.parse(String(init.body));
    expect(String(init.body)).not.toContain(token);
    writes.push(path);
    if(path==="/git/trees"){
      expect(body.base_tree).toBe("base");
      expect(body.tree.map((x:{path:string})=>x.path)).toEqual(["mory/space.html","mory/style.css"]);
    }
    if(path==="/git/commits")expect(body.parents).toEqual(["head"]);
    if(path==="/git/refs/heads/dev"){
      expect(init.method).toBe("PATCH");
      expect(body.force).toBe(false);
    }
    return Response.json({sha:"published"+writes.length});
  });
  const space=await new KeySession(key).open();
  expect(space.page.html.length).toBeGreaterThan(1_000_000);
  await expect(space.publishPage("truncated","original")).rejects.toThrow();
  conflict=true;
  await expect(space.publishPage(html,"original")).rejects.toThrow("stale");
  expect(writes).toEqual([]);
  conflict=false;
  const updates=new Map([["space.html",new TextEncoder().encode(html+" ".repeat(1100001))],["style.css",new TextEncoder().encode("body{}")]]);
  const next=await space.publishProject(updates,"original");
  expect(next.files.size).toBe(2);
  expect(writes).toEqual(["/git/blobs","/git/blobs","/git/trees","/git/commits","/git/refs/heads/dev"]);
});
it("never sends credentials for public spaces, hides private records and denies writes",async()=>{
  const request=vi.fn(async (url:string,init:RequestInit)=>{
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(init.credentials).toBe("omit");
    expect(init.method).toBe("GET");
    if(url.includes("/git/trees/main"))return fixture("v1");
    if(url.endsWith("/git/blobs/v1"))return blob("v1","<html><body>ok</body></html>");
    if(url.endsWith("memories.json"))return Response.json({sha:"data",content:btoa(JSON.stringify([
      {id:"a",tags:[],payload:{content:"public"}},{id:"b",tags:[],payload:{content:"private"},isPrivate:true}
    ]))});
    return Response.json({private:false,full_name:"me/demo",default_branch:"main"});
  });
  vi.stubGlobal("fetch",request);
  const space=await new KeySession(await unlock("me/demo","")).open();
  expect(space.publicAccess).toBe(true);
  expect(space.memories.map(m=>m.id)).toEqual(["a"]);
  await expect(space.remove("a")).rejects.toThrow("Read-only");
  await expect(space.publishPage(space.page.html,"v1")).rejects.toThrow("Read-only");
  expect(request).toHaveBeenCalledTimes(4);
});

it("uses anonymous public files on quota exhaustion and resolves nested assets",async()=>{
  const raw="https://raw.githubusercontent.com/me/demo/HEAD/mory/";
  const files=new Map([
    ["space.html",'<html><body><script src="/mory-sdk.js"></script><script src="app.js"></script></body></html>'],
    ["app.js","window.loaded=true"],
    ["memories.json",JSON.stringify([{id:"hidden",payload:{content:"test"},tags:[],isPrivate:true}])]
  ]);
  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    if(url.includes("api.github.com"))return new Response("",{status:403,headers:{"x-ratelimit-remaining":"0"}});
    expect(url.startsWith(raw)).toBe(true);
    const body=files.get(url.slice(raw.length));
    return body?new Response(body):new Response(null,{status:404});
  });
  const session=await new KeySession("me/demo").open();
  expect(session.page.html).toContain("data:text/javascript");
  expect(session.memories).toEqual([]);
  const before=session.page.sha;
  files.set("app.js","window.loaded=false");
  expect((await session.refresh()).sha).not.toBe(before);
  await expect(session.remove("hidden")).rejects.toThrow("Read-only");
});

it("does not send private keys to a fallback host or treat permission failures as rate limits",async()=>{
  const request=vi.fn(async()=>new Response("",{status:403,headers:{"x-ratelimit-remaining":"0","x-ratelimit-reset":"2000000000"}}));
  vi.stubGlobal("fetch",request);
  await expect(new KeySession(key).open()).rejects.toMatchObject({resetAt:2000000000000});
  expect(request).toHaveBeenCalledTimes(1);
  request.mockImplementation(async()=>new Response("",{status:403}));
  await expect(new KeySession("me/demo").open()).rejects.toThrow("GitHub HTTP 403");
  expect(request).toHaveBeenCalledTimes(2);
});

it("checks an unchanged private project with one conditional request and backs off on 429",async()=>{
  let limited=false;
  const request=vi.fn(async(url:string,init:RequestInit)=>{
    if(url.endsWith("/one"))return Response.json({private:true,full_name:"me/one",default_branch:"main"});
    if(url.includes("/git/trees/")){
      if(limited)return new Response("",{status:429,headers:{"retry-after":"120"}});
      if(new Headers(init.headers).get("if-none-match")==='"abc"')return new Response(null,{status:304});
      const tree=fixture("old");
      tree.headers.set("etag",'"abc"');
      return tree;
    }
    if(url.endsWith("/old"))return blob("old","<html><body>connected</body></html>");
    return new Response(null,{status:404});
  });
  vi.stubGlobal("fetch",request);
  const session=await new KeySession(key).open();
  request.mockClear();
  expect(await session.refresh()).toBe(session.page);
  expect(request).toHaveBeenCalledTimes(1);
  expect(new Headers(request.mock.calls[0][1].headers).get("if-none-match")).toBe('"abc"');
  limited=true;
  await expect(session.refresh()).rejects.toThrow("rateLimit");
  await expect(session.refresh()).rejects.toThrow("rateLimit");
  expect(session.retryAt).toBeGreaterThan(Date.now()+100000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(session.page.html).toContain("connected");
});

it("requires public repository push access for encrypted editor keys and prohibits memory writes",async()=>{
  const editor=makeKey("me/one",token,true);
  const encrypted=await protect(editor,"sample-long-password");
  const raw=await unlock(encrypted,"sample-long-password");
  let push=false;
  vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
    expect(init.method).toBe("GET");
    if(url.endsWith("/one"))return Response.json({private:false,full_name:"me/one",default_branch:"main",permissions:{push}});
    if(url.includes("/git/trees/"))return fixture("page");
    if(url.includes("/git/blobs/"))return blob("page","<html><body>example</body></html>");
    return new Response(null,{status:404});
  });
  await expect(new KeySession(raw).open()).rejects.toThrow("editor");
  push=true;
  const session=await new KeySession(raw).open();
  expect(session.publicEditor).toBe(true);
  expect(session.readOnlyData).toBe(true);
  await expect(session.remove("test")).rejects.toThrow("Read-only");
  await expect(new KeySession(key).open()).rejects.toThrow("private");
});
