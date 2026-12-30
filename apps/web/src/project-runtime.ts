import { init, parse } from "es-module-lexer";
import postcss from "postcss";
import valueParser from "postcss-value-parser";
import { encode, entry, mediaType, source, type Files } from "./project";

const origin="https://project.invalid/";
function resolve(ref:string,from:string){
  if(!ref || /^(?:#|\/\/|[a-z][\w+.-]*:)/i.test(ref) || ref==="/mory-sdk.js")return;
  const url=new URL(ref,new URL(from,origin));
  if(!url.href.startsWith(origin))throw Error("path");
  return decodeURIComponent(url.pathname.slice(1));
}
const decoder=new TextDecoder("utf-8",{fatal:true});
const encoder=new TextEncoder();
const data=(path:string,bytes:Uint8Array)=>"data:"+mediaType(path)+";base64,"+encode(bytes);

// Runs inside the sandbox. The embedded map only contains approved project resources.
function installAssets(urls:Record<string,string>){
  const local=(ref:string)=>{
    const url=new URL(ref,"https://project.invalid/");
    if(url.origin!=="https://project.invalid")return;
    const name=decodeURIComponent(url.pathname.slice(1));
    if(Object.hasOwn(urls,name))return urls[name]+url.hash;
  };
  const nativeFetch=window.fetch.bind(window);
  window.fetch=(input,init)=>{
    if(typeof input==="string"){
      const url=local(input);
      if(url)return nativeFetch(url,init);
    }
    return nativeFetch(input,init);
  };
  for(const proto of [HTMLImageElement.prototype,HTMLMediaElement.prototype,HTMLSourceElement.prototype]){
    const src=Object.getOwnPropertyDescriptor(proto,"src");
    if(src?.set)Object.defineProperty(proto,"src",{...src,set(value:string){src.set!.call(this,local(value)??value);}});
  }
}

export class MissingAsset extends Error {
  constructor(readonly path:string){super("asset")}
}

export async function renderProject(files:Files,discover=false){
  const html=source(files);
  if(!discover&&files.size===1)return html;
  await init;
  const doc=document.implementation.createHTMLDocument("");
  doc.documentElement.innerHTML=html;
  const root=html.match(/<html\s+([^>]+)>/i);
  if(root){
    const holder=doc.createElement("template");
    holder.innerHTML="<div "+root[1]+"></div>";
    for(const attr of holder.content.firstElementChild?.attributes??[])doc.documentElement.setAttribute(attr.name,attr.value);
  }
  const urls:Record<string,string>=Object.create(null);
  const imports:Record<string,string>=Object.create(null);
  const pending=new Set<string>();
  const bytes=(name:string)=>{
    const value=files.get(name);
    if(!value)throw new MissingAsset(name);
    return value;
  };
  function asset(ref:string,from:string){
    const name=resolve(ref,from);
    if(!name)return ref;
    if(!urls[name]){
      if(pending.has(name))throw Error("asset");
      pending.add(name);
      const body=bytes(name);
      urls[name]=data(name,name.endsWith(".css")?encoder.encode(css(decoder.decode(body),name)):body);
      pending.delete(name);
    }
    return urls[name]+(ref.includes("#")?ref.slice(ref.indexOf("#")):"");
  }
  function css(input:string,from:string){
    const sheet=postcss.parse(input,{from:undefined});
    const rewrite=(value:string,atImport=false)=>{
      const parsed=valueParser(value);
      parsed.walk(node=>{
        if(node.type==="function"&&node.value.toLowerCase()==="url"){
          const arg=node.nodes[0];
          if(arg&&(arg.type==="word"||arg.type==="string"))arg.value=asset(arg.value,from);
          return false;
        }
        if(atImport && node===parsed.nodes[0] && node.type==="string")node.value=asset(node.value,from);
      });
      return parsed.toString();
    };
    sheet.walkDecls(d=>{if(/url\(/i.test(d.value))d.value=rewrite(d.value);});
    sheet.walkAtRules("import",rule=>{rule.params=rewrite(rule.params,true);});
    return sheet.toString();
  }
  function moduleCode(code:string,from:string){
    const [refs]=parse(code);
    for(const item of [...refs].reverse()){
      if(!item.n)continue;
      const name=resolve(item.n,from);
      if(!name)continue;
      const id=moduleId(name);
      code=code.slice(0,item.s)+(item.d>=0?JSON.stringify(id):id)+code.slice(item.e);
    }
    return code;
  }
  function moduleId(name:string){
    const id="mory-file:"+encodeURIComponent(name);
    if(!(id in imports)){
      imports[id]=""; // Break cycles before traversing dependencies.
      imports[id]=data(name,encoder.encode(moduleCode(decoder.decode(bytes(name)),name)));
    }
    return id;
  }
  for(const script of doc.querySelectorAll("script")){
    const ref=script.getAttribute("src");
    if(script.type==="module"){
      const name=ref&&resolve(ref,entry);
      if(name)script.setAttribute("src",imports[moduleId(name)]);
      else if(!ref)script.textContent=moduleCode(script.textContent??"",entry);
    }else if(ref)script.setAttribute("src",asset(ref,entry));
  }
  for(const node of doc.querySelectorAll("style"))node.textContent=css(node.textContent??"",entry);
  for(const node of doc.querySelectorAll("[style]"))node.setAttribute("style",css(node.getAttribute("style")!,entry));
  for(const [selector,attr] of [["link[rel~=stylesheet],link[rel~=icon],link[rel=preload],link[rel=modulepreload],use,image","href"],["img,source,video,audio,track,input","src"],["video","poster"]]){
    for(const node of doc.querySelectorAll(selector)){
      const ref=node.getAttribute(attr);
      if(ref)node.setAttribute(attr,asset(ref,entry));
    }
  }
  for(const el of doc.querySelectorAll("[srcset]")){
    const list=el.getAttribute("srcset")!;
    if(!list.includes("data:"))el.setAttribute("srcset",list.split(",").map(part=>part.trim().replace(/^\S+/,ref=>asset(ref,entry))).join(", "));
  }
  for(const [path,body] of files){
    if(!/\.(?:m?js|css|html)$/i.test(path))urls[path]??=data(path,body);
  }
  const json=(value:unknown)=>JSON.stringify(value).replace(/</g,"\\u003c");
  const map=doc.createElement("script");
  map.type="importmap";
  map.textContent=json({imports});
  const runtime=doc.createElement("script");
  runtime.textContent="("+installAssets.toString()+")("+json(urls)+");";
  doc.head.prepend(map,runtime);
  return "<!doctype html>"+doc.documentElement.outerHTML;
}
