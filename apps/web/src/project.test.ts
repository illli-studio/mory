import { expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { allowed, exportZip, manifest, marker, readUpload, revision, source, type Files } from "./project";
import { renderProject } from "./project-runtime";
import { spacePrompt } from "./space-prompt";

const html='<html lang="zh"><head><link rel="stylesheet" href="./css/main.css"></head><body><img src="assets/x.png"><script src="/mory-sdk.js"></script><script type="module" src="./app.js"></script></body></html>';
function project():Files{
  return new Map([
    ["space.html",strToU8(html)],
    ["css/main.css",strToU8('body{background:url("../assets/x.png")}')],
    ["app.js",strToU8('import "./lib/a.js";')],
    ["lib/a.js",strToU8('import "../app.js";')],
    ["assets/x.png",new Uint8Array([0,255,1])]
  ]);
}
it("packs scripts, cyclic imports, nested CSS and binary assets without changing source",async()=>{
  const files=project();
  const result=await renderProject(files);
  expect(result).toContain('lang="zh"');
  expect(result).toContain('src="/mory-sdk.js"');
  expect(result).toContain("data:image/png;base64,AP8B");
  expect(result).toContain("mory-file:lib%2Fa.js");
  expect(result).toContain("data:text/css;base64,");
  expect(source(files)).toBe(html);
  files.delete("assets/x.png");
  await expect(renderProject(files)).rejects.toThrow("asset");
});
it("excludes unrelated files and detects resource-only changes regardless of list order",async()=>{
  const tree=["mory/space.html","mory/css/main.css","README.md","mory/memories.json","mory/.env","mory/chunks/1.json","mory/assets/list.json"].map(path=>({path,type:"blob",mode:"100644",sha:path}));
  const files=manifest({tree});
  expect([...files.keys()]).toEqual(["space.html","css/main.css","assets/list.json"]);
  const sha=await revision(files);
  expect(await revision(manifest({tree:tree.reverse()}))).toBe(sha);
  files.set("css/main.css","new");
  expect(await revision(files)).not.toBe(sha);
  expect(()=>manifest({tree,truncated:true})).toThrow("tree");
});
it("round-trips the original files via ZIP and rejects stale or unsafe updates",()=>{
  const files=project();
  const zip=exportZip({files,sha:"v1",html:"rendered",versions:new Map()});
  const restored=readUpload(zip,true,"v1");
  expect([...restored.keys()]).toEqual([...files.keys()]);
  for(const [name,bytes] of files)expect(Array.from(restored.get(name)!)).toEqual(Array.from(bytes));
  expect(()=>readUpload(zip,true,"v2")).toThrow("stale");
  for(const path of ["../escape.js","assets/../../x.js","memories.json","/root.css","node_modules/index.js","assets/.secret.js","assets\\..\\evil.js"]){
    expect(allowed(path)).toBe(false);
    const bad=zipSync({"space.html":strToU8(html+marker("v1")),[path]:strToU8("bad")});
    expect(()=>readUpload(bad,true,"v1")).toThrow("path");
  }
});
it("keeps the brief short and excludes query strings and secrets from the guide URL",()=>{
  history.replaceState(null,"","/preview/?code=private#k=secret");
  try{
    for(const zh of [true,false]){
      const prompt=spacePrompt("sample/demo","my diary",zh);
      expect(prompt).toContain("/preview/mory.md");
      expect(prompt).toContain("sample/demo");
      expect(prompt).toContain("my diary");
      expect(prompt).not.toMatch(/secret|code=|mory.ready|space.html|SDK/);
    }
    expect(spacePrompt("sample/demo","edit",true,true)).toContain("/preview/#s=sample/demo");
    expect(spacePrompt("sample/demo","edit",true)).toContain("https://github.com/sample/demo");
    expect(spacePrompt("","demo",true)).toContain("私有空间");
    expect(spacePrompt("","demo",true,true)).toContain("公开展示");
  }finally{history.replaceState(null,"","/");}
});
