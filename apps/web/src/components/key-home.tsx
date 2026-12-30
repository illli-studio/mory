import {authorize,completeAuthorization,getAppConfig,type AppConfig} from "../github-app";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowLeft, Check, Copy, Download, FileCheck2, Upload, FileKey2, KeyRound, Settings, Sun, Moon, X } from "lucide-react";
import { useTheme } from "../theme";
import { useLanguage } from "../i18n";
import { RateLimited, KeySession, makeKey, protect, SESSION_KEY, unlock } from "../mory-key";
import { exportZip, readUpload } from "../project";
import { repository } from "../space";
import { SpaceFrame } from "./space-frame";
import { guideUrl, spacePrompt } from "../space-prompt";

function ThemeToggle(){
  const {dark,setTheme}=useTheme();
  const zh=useLanguage().language==="zh";
  const label=dark?(zh?"切换到浅色":"Switch to light mode"):(zh?"切换到深色":"Switch to dark mode");
  return <button className="theme-toggle" type="button" aria-label={label} title={label}
    onClick={()=>setTheme(dark?"default":"terminal")}>
    {dark?<Sun size={18}/>:<Moon size={18}/>}
  </button>;
}

function CopyButton({value,label}:{value:string;label:string}) {
  const [copied,setCopied]=useState("");
  const [manual,setManual]=useState(false);
  const zh=useLanguage().language==="zh";
  const done=copied===value;
  return <><button type="button" className="key-primary" onClick={async()=>{
    try { await navigator.clipboard.writeText(value); setCopied(value); setManual(false); }
    catch { setManual(true); }
  }}>{done?<Check size={16}/>:<Copy size={16}/>}{done?(zh?"已复制":"Copied"):label}</button>
  {manual && <textarea readOnly value={value} onFocus={e=>e.currentTarget.select()}/>}</>;
}

function normalizeEntry(input:string){
  const value=input.trim();
  const encrypted=value.match(/^https?:\/\/[^\s#]+#k=(mx1\.[\w-]+)$/i);
  if(encrypted)return encrypted[1];
  const match=value.match(/^https?:\/\/[^\s#]+#s=([\w.-]+\/[\w.-]+)$/i);
  if(match && repository(match[1])===match[1])return match[1];
  return repository(value)||value;
}

function publicLink(repo:string){
  if(!repo || repository(repo)!==repo) throw Error("format");
  return location.origin+location.pathname+"#s="+repo;
}

function isPreview(){
  return ["localhost","127.0.0.1","[::1]"].includes(location.hostname);
}

function Share({repo}:{repo:string}){
  const zh=useLanguage().language==="zh";
  const local=isPreview();
  const value=publicLink(repo);
  const [fallback,setFallback]=useState(false);
  return <>
    <div className="key-line"><code>{repo}</code><small>{zh?"公开 · 只读":"Public · Read only"}</small></div>
    <p>{local?(zh?"本机链接仅供预览。给朋友请复制公开钥匙，在 Mory 首页粘贴。":"Preview links work here only. Send friends the public key to paste into Mory."):
      (zh?"收到链接的人可查看公开内容，无需登录。":"Anyone with the link can view the public space without signing in.")}</p>
    {navigator.share && !fallback && <button className="key-primary" onClick={async()=>{
      try{await navigator.share(local?{text:repo}:{url:value,title:repo});}
      catch(e){if(!(e instanceof Error && e.name==="AbortError"))setFallback(true);}
    }}>{zh?"分享空间":"Share space"}</button>}
    <CopyButton value={value} label={local?(zh?"复制本机链接":"Copy preview link"):(zh?"复制分享链接":"Copy share link")}/>
    <button type="button" onClick={()=>{location.hash="edit="+repo}}><KeyRound size={16}/>{zh?"我是作者，获取编辑钥匙":"Get an editor key"}</button>
    {local&&<CopyButton value={repo} label={zh?"复制公开钥匙":"Copy public key"}/>}
  </>;
}

function AiBrief({idea,repo="",share=false}:{idea:string;repo?:string;share?:boolean}){
  const zh=useLanguage().language==="zh";
  return <>
    <CopyButton value={spacePrompt(repo,idea,zh,share)} label={zh?"复制给 AI":"Copy for AI"}/>
    {isPreview()&&<small>{zh?"外部 AI 无法访问本机时，附上":"For remote AI, attach "}<a href={guideUrl()} download="mory.md">mory.md</a></small>}
  </>;
}

function accessError(error:unknown,zh:boolean){
  if(error instanceof RateLimited){
    const time=error.resetAt>Date.now()?new Date(error.resetAt).toLocaleTimeString(zh?"zh-CN":"en",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"";
    return zh?"GitHub 请求已达上限，请"+(time?time+" 后":"稍后")+"重试。":"GitHub request limit reached. Retry "+(time?"after "+time:"later")+".";
  }
  if(error instanceof Error && error.message==="GitHub HTTP 401")return zh?"GitHub 授权已失效，请重新授权。":"GitHub authorization expired. Reconnect your account.";
  if(error instanceof Error && error.message==="GitHub HTTP 403")return zh?"GitHub 拒绝访问，请检查仓库授权或访问限制。":"GitHub denied access. Check repository permissions or access restrictions.";
}

function EditTools({session,page,onPublish}:{session:KeySession;page:KeySession["page"];onPublish:(next:KeySession["page"])=>void}) {
  const [idea,setIdea]=useState("");
  const [file,setFile]=useState<File>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const zh=useLanguage().language==="zh";
  const t=(a:string,b:string)=>zh?a:b;
  const picker=useRef<HTMLInputElement>(null);
  const [dragging,setDragging]=useState(false);
  function choose(files:FileList|null){
    if(busy||!files?.length)return;
    const next=files[0];
    if(files.length!==1||!next.size||!/[.](zip|html)$/i.test(next.name)){
      setFile(undefined);
      setError(t("请选择一个非空 ZIP 或 HTML 文件。","Select one non-empty ZIP or HTML file."));
      return;
    }
    setFile(next);setError("");
  }
  async function publish(){
    if(!file || busy)return;
    setBusy(true);setError("");
    try {
      const files=readUpload(new Uint8Array(await file.arrayBuffer()),/\.zip$/i.test(file.name),page.sha);
      const next=await session.publishProject(files,page.sha);
      onPublish(next);
    } catch(e) {
      const access=accessError(e,zh);
      if(access){setError(access);return;}
      const reason=e instanceof Error?e.message:"";
      setError(reason==="stale"||reason.includes("409")||reason.includes("422")?
        t("版本标记缺失或已过期，请下载最新项目后重新修改。","Missing or stale revision. Download the current page and retry."):
        t("发布失败，请检查项目结构、资源路径和仓库写入权限。","Check the HTML, connection and repository write access."));
    } finally {setBusy(false);}
  }
  return <>
    <textarea rows={3} placeholder={t("告诉 AI 你想改什么…","Describe a change…")} value={idea} onChange={e=>setIdea(e.target.value)}/>
    <AiBrief repo={session.repo} idea={idea} share={session.publicEditor}/>
    <small>{session.publicEditor?t("包含公开链接，不含编辑钥匙。","Includes the public link, never the editor key."):t("包含仓库地址，不含私人钥匙。","Includes the repository address, never your key.")} {t("若 AI 无权访问，请通过文件修改。","Use a file if the AI lacks access.")}</small>
    <details className="key-upload">
      <summary>{t("通过文件修改","Edit via file")}</summary>
      <div className="upload-body">
        <button disabled={busy} onClick={()=>download("mory.zip",new Uint8Array(exportZip(page)))}><Download size={16}/>{t("下载项目 ZIP","Download project ZIP")}</button>
        <div className="upload-zone" data-drag={dragging} data-selected={!!file}
          onDragOver={e=>{e.preventDefault();if(!busy)setDragging(true)}}
          onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))setDragging(false)}}
          onDrop={e=>{e.preventDefault();setDragging(false);choose(e.dataTransfer.files)}}>
          <input ref={picker} hidden type="file" disabled={busy} accept=".html,.zip,text/html,application/zip" onChange={e=>{choose(e.target.files);e.target.value=""}}/>
          <button type="button" className="pick-project" disabled={busy} onClick={()=>picker.current?.click()}>
            {file?<FileCheck2 size={21}/>:<Upload size={21}/>}
            <span>{file?<><strong>{file.name}</strong><small>{file.size<1024?file.size+" B":file.size<1048576?Math.ceil(file.size/1024)+" KB":(file.size/1048576).toFixed(1)+" MB"} · {t("点击更换","Replace")}</small></>:<>
              <strong>{dragging?t("松开以选择文件","Drop file here"):t("选择文件或拖到这里","Choose or drop a file")}</strong>
              <small>{t("项目 ZIP 或 HTML 文件","Project ZIP or HTML")}</small></>}</span>
          </button>
          {file&&<button type="button" className="remove-file" aria-label={t("移除文件","Remove file")} disabled={busy} onClick={()=>{setFile(undefined);setError("")}}><X size={17}/></button>}
        </div>
        {error&&<p role="alert">{error}</p>}
        <small>{session.publicEditor?t("保留版本注释。更新将对所有访客可见。","Keep the version comment. Updates are public."):t("保留版本注释。新代码能读写记忆，请只发布可信文件。","Keep the revision comment. Only publish trusted code, as it can read and edit memories.")}</small>
        <button className="key-primary" disabled={busy||!file} onClick={publish}>{busy?t("正在发布…","Publishing…"):t("发布到当前仓库","Publish to this repository")}</button>
      </div>
    </details>
  </>;
}

function download(name:string,content:BlobPart){
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob([content],{type:"application/octet-stream"}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),3000);
}

function KeyDesktop({session,leave}:{session:KeySession;leave:()=>void}) {
  const zh=useLanguage().language==="zh";
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState(session.page);
  const [status,setStatus]=useState("");
  const dirty=useRef(false);
  const pending=useRef<typeof page | null>(null);
  const busy=useRef(false);
  const lastCheck=useRef(Date.now());
  function exit(){
    if (dirty.current && !confirm(zh?"放弃未保存的修改？":"Discard unsaved changes?")) return;
    session.close();
    leave();
  }
  async function check(){
    if(busy.current)return;
    busy.current=true;
    lastCheck.current=Date.now();
    try {
      const next=await session.refresh();
      pending.current=next.sha===page.sha?null:next;
      if(!dirty.current && pending.current){setPage(next);pending.current=null;}
      setStatus(pending.current?(zh?"草稿保存后更新":"Update pending save"):(zh?"已同步":"Synced"));
    } catch(e) { setStatus(accessError(e,zh)??(zh?"无法同步，请检查网络和令牌权限":"Sync failed. Check your network and token.")); }
    finally {busy.current=false;}
  }
  useEffect(()=>{
    const tick=()=>{
      const now=Date.now();
      if(document.hidden||!navigator.onLine||busy.current)return;
      const interval=session.publicAccess?300000:90000;
      if(session.retryAt>lastCheck.current){
        if(now>=session.retryAt)void check();
      }else if(now-lastCheck.current>=interval)void check();
    };
    const timer=setInterval(tick,15000);
    document.addEventListener("visibilitychange",tick);
    window.addEventListener("online",tick);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",tick);window.removeEventListener("online",tick);};
  },[page.sha]);
  return <main className="space-shell">
    <SpaceFrame session={session} host={{html:page.html,check,exit,markDirty(value){
      dirty.current=value;
      if(!value && pending.current){setPage(pending.current);pending.current=null;setStatus("");}
    }}}/>
    <button className="mory-gear" aria-label={zh?"设置":"Settings"} onClick={()=>setOpen(true)}><Settings size={18}/></button>
    {open && <div className="space-settings-layer">
      <button className="space-settings-scrim" aria-label="Close" onClick={()=>setOpen(false)}/>
      <aside className="space-settings-drawer key-tools" role="dialog">
        <div className="key-line"><strong>{session.publicAccess?(zh?"分享空间":"Share space"):session.repo}</strong><div className="key-controls"><ThemeToggle/><button aria-label="Close settings" onClick={()=>setOpen(false)}><X size={18}/></button></div></div>
        {session.publicAccess?<Share repo={session.repo}/>:<>
        {session.publicEditor&&<><small>{zh?"作者模式 · 公开展示":"Editor · Public showcase"}</small><CopyButton value={publicLink(session.repo)} label={zh?"复制分享链接":"Copy public link"}/></>}
        <h2>{zh?"让 AI 修改空间":"Edit with AI"}</h2>
        <EditTools session={session} page={page} onPublish={next=>{
          if(dirty.current){pending.current=next;setStatus(zh?"保存草稿后更新":"Update after saving");}
          else {pending.current=null;setPage(next);setStatus(zh?"已发布":"Published");setOpen(false);}
        }}/>
        </>}
        <button onClick={()=>void check()}>{zh?"检查更新":"Check for updates"}</button>
        <small role="status">{status}</small>
        <button onClick={exit}>{zh?"退出并切换钥匙":"Sign out and switch keys"}</button>
      </aside>
    </div>}
  </main>;
}

const errors:Record<string,[string,string]>={
  editor:["请使用具有该公开仓库写入权限的作者账号授权。","Use an account with push access to this public repository."],
  auth:["授权未完成，请确认已为这个仓库安装 GitHub App，再重新连接。","Grant repository access to the GitHub App and reconnect."],
  format:["请检查仓库名和钥匙格式。制钥匙需要 GitHub 细粒度令牌。","Check the key or repository. Use a fine-grained GitHub token."],
  private:["请使用专属的 GitHub 私有仓库。","Use a dedicated private GitHub repository."],
  publicMissing:["未找到公开空间，请检查分享链接和仓库可见性。","Public space not found. Check the share link and repository visibility."],
  page:["未找到 mory/space.html。请确认 AI 已推送页面，且令牌有代码读取权限。","Check that mory/space.html was pushed and the token has Contents access."],
  decrypt:["密码不正确或钥匙已损坏。","Incorrect password or damaged key."],
  password:["加密密码至少需要 10 个字符。","Use at least 10 characters."],
  schema:["记忆文件格式不兼容，未进行写入。","Incompatible memory file. Nothing written."],
  asset:["项目资源缺失或路径错误，请检查 mory 目录。","Missing project asset. Check paths in mory/."],
  tree:["仓库目录过大，无法完整加载。","GitHub returned an incomplete repository tree."],
};

export function KeyHome(){
  const [encrypt,setEncrypt]=useState(true);
  const {language,setLanguage}=useLanguage();
  const zh=language==="zh";
  const t=(a:string,b:string)=>zh?a:b;
  const [share,setShare]=useState(false);
  const [privateSetup,setPrivateSetup]=useState(true);
  const [manual,setManual]=useState(false);
  const [app,setApp]=useState<AppConfig|null>(null);
  const preset=repository(location.hash.match(/^#(?:create|edit)=(.+)$/)?.[1]||"");
  const editorSetup=!!preset&&location.hash.startsWith("#edit=");
  const [mode,setMode]=useState<"enter"|"create"|"make"|"save">(preset?"make":"enter");
  const [idea,setIdea]=useState("");
  const [url,setUrl]=useState(preset);
  const [key,setKey]=useState("");
  const [password,setPassword]=useState("");
  const [saved,setSaved]=useState("");
  const [session,setSession]=useState<KeySession>();
  const prepared=useRef<{value:string;connection:KeySession} | null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const restoring=useRef(false);
  const repo=repository(url);
  const make=mode==="make";
  useEffect(()=>{if(make&&!editorSetup)void getAppConfig().then(setApp)},[make,editorSetup]);
  function go(next:typeof mode){
    prepared.current?.connection.close();
    prepared.current=null;
    setKey("");setPassword("");setSaved("");setError("");setMode(next);setPrivateSetup(true);setManual(false);setEncrypt(true);
    if(location.hash)history.replaceState(null,"",location.pathname+"#key");
  }
  function enter(value:string,connection:KeySession){
    if(connection.publicAccess) sessionStorage.removeItem(SESSION_KEY);
    else sessionStorage.setItem(SESSION_KEY,value);
    history.replaceState(null,"",connection.publicAccess?publicLink(connection.repo):location.pathname+"#key");
    prepared.current=null;
    setKey("");setSaved("");setPassword("");setMode("enter");setSession(connection);
  }
  function finishSetup(backup:boolean){
    const item=prepared.current;
    if(!item)return;
    if(backup&&!item.connection.publicAccess)download("mory.key",saved);
    enter(item.value,item.connection);
  }
  async function submit(input=key){
    if(busy)return;
    setBusy(true);setError("");
    try{
      if(make && privateSetup && encrypt && password.length<10)throw Error("password");
      const value=make?(privateSetup?makeKey(repo,input.trim(),editorSetup):repo):await unlock(normalizeEntry(input),password);
      const output=make&&privateSetup&&encrypt?await protect(value,password):value;
      const connection=await new KeySession(value).open();
      if(make){
        prepared.current={value,connection};
        setSaved(output);setMode("save");setPassword("");setKey("");
      } else enter(value,connection);
    }catch(e){
      if(!make && !(e instanceof RateLimited)) sessionStorage.removeItem(SESSION_KEY);
      if(!make && repository(normalizeEntry(input)))setKey(normalizeEntry(input));
      const message=e instanceof Error?e.message:"";
      const access=accessError(e,zh);
      if(access){setError(access);return;}
      const http=message.match(/^GitHub HTTP \d+$/);
      setError(errors[message]?.[zh?0:1] || (http?message+" · ":"")+t("连接失败，请检查仓库、令牌权限和网络。","Check the repository, token permissions and network."));
    }finally{setBusy(false);}
  }
  useEffect(()=>{
    if(restoring.current)return;
    if(location.hash.startsWith("#k=")){
      restoring.current=true;
      const encrypted=location.hash.slice(3);
      history.replaceState(null,"",location.pathname+"#key");
      if(!/^mx1\.[\w-]+$/.test(encrypted)||encrypted.length>1024)setError(errors.format[zh?0:1]);
      else setKey(encrypted);
      return;
    }
    const query=new URLSearchParams(location.search);
    if(query.has("state") && (query.has("code")||query.has("error"))){
      if(restoring.current)return;
      restoring.current=true;
      history.replaceState(null,"",location.pathname+"#key");
      sessionStorage.removeItem(SESSION_KEY);
      setBusy(true);
      completeAuthorization(query).then(async grant=>{
        setUrl(grant.repo);setMode("make");setPrivateSetup(true);
        const connection=await new KeySession(grant.repo,grant.access_token).open();
        enter(JSON.stringify(grant),connection);
      }).catch(e=>setError(accessError(e,zh)??errors.auth[zh?0:1])).finally(()=>setBusy(false));
      return;
    }
    if(location.hash.startsWith("#s=")){
      const path=location.hash.slice(3);
      if(!path || repository(path)!==path){setError(errors.format[zh?0:1]);return;}
      if(!restoring.current){restoring.current=true;void submit(path);}
      return;
    }
    const value=sessionStorage.getItem(SESSION_KEY);
    if(!preset && value && !restoring.current){
      restoring.current=true;
      if(!value.startsWith("{")){void submit(value);return;}
      setBusy(true);
      Promise.resolve().then(async()=>{
        const grant=JSON.parse(value);
        setUrl(grant.repo);setMode("make");
        enter(value,await new KeySession(grant.repo,grant.access_token).open());
      }).catch(e=>{if(!(e instanceof RateLimited))sessionStorage.removeItem(SESSION_KEY);setError(accessError(e,zh)??errors.auth[zh?0:1])}).finally(()=>setBusy(false));
    }
  },[]);
  if(session)return <KeyDesktop session={session} leave={()=>{sessionStorage.removeItem(SESSION_KEY);setSession(undefined);go("enter");}}/>;
  return <main className="key-home">
    <div className="key-controls key-preferences"><ThemeToggle/><button className="key-lang" onClick={()=>setLanguage(zh?"en":"zh")}>{zh?"English":"中文"}</button></div>
    <section className="key-stack">
      {mode==="enter"?<>
        <h1 className="key-word">mory<span>.</span></h1>
        <p className="key-tag">{t("一把钥匙，回到你的空间。","One key to your personal space.")}</p>
      </>:<>
        <button className="key-back" disabled={busy} onClick={()=>go("enter")}><ArrowLeft size={16}/> Mory</button>
        <h1>{mode==="create"?t("创建你的空间","Create your space"):make?(editorSetup?t("获取编辑钥匙","Get your editor key"):t("获取空间钥匙","Get your space key")):t("保存你的钥匙","Save your key")}</h1>
      </>}
      {mode==="create"?<>
        <div className="key-choice">
          <button aria-pressed={!share} onClick={()=>setShare(false)}>{t("私有空间","Private")}</button>
          <button aria-pressed={share} onClick={()=>setShare(true)}>{t("公开展示","Public")}</button>
        </div>
        {share?<p>{t("AI 会新建公开仓库并发回分享链接。请勿在公开仓库中保存隐私数据。","AI creates a new public repository and returns a share link. Keep private data out of this repository.")}</p>:<p>{t("写下想法，复制给已连接 GitHub 的 AI。它会发回你的空间链接。","Describe your app. A GitHub-connected coding agent can create your private repo, publish the page and return a link to your space.")}</p>}
        <textarea rows={4} value={idea} onChange={e=>setIdea(e.target.value)} placeholder={t("比如，做一本会随心情变色的日记…","A journal that changes color with my mood…")}/>
        <AiBrief idea={idea} share={share}/>
        <button onClick={()=>go("make")}>{t("已有仓库，获取钥匙","Get a key for an existing repository")}</button>
      </>:mode==="save"?<>
        {prepared.current?.connection.publicAccess?<Share repo={repo}/>:<>
        <div className="key-line"><KeyRound size={19}/><strong>{repo}</strong><small>{saved.startsWith("mx1.")?t("已加密","Encrypted"):t("仅限本人","Private")}</small></div>
        <p>{t("换设备时，导入这份文件就能进入。请妥善保存，不要转发。","Import this file on another device to reconnect. Keep it private.")}</p>
        <button className="key-primary" onClick={()=>finishSetup(true)}><Download size={16}/>{t("保存钥匙并进入","Save key and enter")}</button>
        {saved.startsWith("mx1.")&&<small>{isPreview()?t("本机网址仅供预览。换设备请保存钥匙文件。","Preview URL only. Save the file to switch devices."):t("把私人网址粘贴到浏览器，输入密码即可进入。请勿分享。","Open your private URL and enter your password. Never share it.")}</small>}
        <div className="key-actions">{saved.startsWith("mx1.")?
          <CopyButton value={location.origin+location.pathname+"#k="+saved} label={t("复制私人网址","Copy private URL")}/>:
          <CopyButton value={saved} label={t("复制钥匙","Copy key")}/>}
        <button onClick={()=>finishSetup(false)}>{t("已复制，直接进入","Enter without downloading")}</button></div>
        </>}
        {prepared.current?.connection.publicAccess&&<button className="key-primary" onClick={()=>finishSetup(false)}>{t("进入空间","Enter space")}<ArrowRight size={16}/></button>}
      </>:<form onSubmit={e=>{e.preventDefault();void submit();}}>
        {make&&<>
          {preset?<div className="repo-target"><strong>{repo}</strong></div>:
            <input aria-label="GitHub repository" disabled={busy} value={url} placeholder="github.com/owner/repo" onChange={e=>{setUrl(e.target.value);setKey("");setPassword("");setError("");}}/>}
          {!preset&&<div className="key-choice">
            <button type="button" aria-pressed={privateSetup} onClick={()=>{setPrivateSetup(true);setError("")}}>{t("私有","Private")}</button>
            <button type="button" aria-pressed={!privateSetup} onClick={()=>{setPrivateSetup(false);setKey("");setError("")}}>{t("公开","Public")}</button>
          </div>}
          {editorSetup&&<p>{t("作者用这把钥匙发布更新。访客只需分享链接，不能修改内容。","Keep this key for publishing. Visitors only need the read-only share link.")}</p>}
          {privateSetup&&repo&&<>
            {app && !manual && <>
              <button type="button" className="key-primary" onClick={()=>authorize(repo,app).catch(()=>setError(errors.auth[zh?0:1]))}>{t("使用 GitHub 授权进入","Continue with GitHub")} <ArrowRight size={16}/></button>
              <p>{t("首次使用，请先","First time? ")}<a target="_blank" rel="noreferrer" href={"https://github.com/apps/"+app.slug+"/installations/new"}>{t("授权此仓库","Grant access to this repository")}</a></p>
              <button type="button" onClick={()=>setManual(true)}>{t("获取跨设备连接钥匙","Get a portable key")}</button>
            </>}
            {(!app||manual)&&<>
              <div className="grant-step">
                <strong>{t("首次连接，只授权这一个仓库","First time? Grant access to this repository only")}</strong>
                <p>{t("在 GitHub 选择 ","On GitHub choose ")}<b>Only select repositories</b>{t("，勾选 ",", select ")}<b>{repo}</b>{t("，然后点击 Generate token。",", then click Generate token.")}</p>
                <small>{t("不要选 All repositories。已预填 Contents 读写权限。","Avoid All repositories. Contents read/write is prefilled.")}</small>
              </div>
              <a className="github-go" target="_blank" rel="noreferrer" href={"https://github.com/settings/personal-access-tokens/new?name=Mory-"+encodeURIComponent(repo.split("/")[1])+"&contents=write&target_name="+encodeURIComponent(repo.split("/")[0])}>{t("打开 GitHub","Open GitHub")} ↗</a>
              {!editorSetup&&<label className="key-encryption">
                <input type="checkbox" checked={encrypt} disabled={busy} onChange={e=>{setEncrypt(e.target.checked);setPassword("");setError("");}}/>
                {t("加密私人钥匙","Encrypt private key")}
              </label>}
              {encrypt?<label className="paste-grant">{t("设置钥匙密码","Set a key password")}
                <input type="password" aria-label="New key password" autoComplete="new-password" minLength={10} required disabled={busy} value={password} onChange={e=>{setPassword(e.target.value);setError("");}} placeholder={t("至少 10 个字符，请牢记","At least 10 characters")}/>
                <small>{t("私人网址和钥匙文件都需要密码解锁。密码无法找回。","Your private URL and file require this password. It cannot be recovered.")}</small>
              </label>:<small>{t("未加密的钥匙可以直接访问仓库，无法生成私人网址。","An unencrypted key grants direct repository access. No private URL will be created.")}</small>}
              <label className="paste-grant">{t("粘贴新令牌，自动生成钥匙","Paste a new token to create your key")}
                <input type="password" autoComplete="off" spellCheck={false} disabled={busy} aria-label="GitHub token" placeholder="github_pat_…" value={key}
                  onChange={e=>{setKey(e.target.value.trim());setError("")}}
                  onPaste={e=>{e.preventDefault();const value=e.clipboardData.getData("text").trim();if(encrypt&&password.length<10){setKey(value);setError(errors.password[zh?0:1]);return;}setKey("");void submit(value)}}/>
              </label>
              <small>{t("以后只用钥匙。令牌和私有钥匙都不要分享。","Next time, use your key. Never share private keys or tokens.")}</small>
              {key&&<button className="key-primary" disabled={busy}>{t("连接","Connect")}</button>}
            </>}
          </>}
          {!privateSetup&&repo&&<button type="button" onClick={()=>{location.hash="edit="+repo}}><KeyRound size={16}/>{t("获取编辑钥匙","Get an editor key")}</button>}
          {!privateSetup&&<button className="key-primary" disabled={!repo||busy}>{t("获取公开链接","Get public link")}</button>}
        </>}
        {!make&&<div className="key-input">
          <KeyRound size={19}/>
          <input type="password" disabled={busy} autoComplete="off" aria-label="Mory Key" placeholder={t("粘贴钥匙或分享链接","Paste a key or shared link")} value={key}
            onPaste={e=>{
              const value=e.clipboardData.getData("text").trim();
              if(!value)return;
              const entry=normalizeEntry(value);
              if(entry.startsWith("mx1.")){e.preventDefault();setKey(entry);setPassword("");setError("");return;}
              e.preventDefault();setError("");setKey("");void submit(value);
            }} onChange={e=>{setKey(e.target.value.includes("#k=")?normalizeEntry(e.target.value):e.target.value.trim());setError("");}}/>
          <button type="submit" aria-label={t("进入空间","Enter space")} disabled={!key||busy}><ArrowRight size={20}/></button>
        </div>}
        {!make&&key.startsWith("mx1.")&&<input type="password" autoComplete="new-password" disabled={busy} value={password} onChange={e=>setPassword(e.target.value)} autoFocus aria-label="Key password" placeholder={t("输入钥匙密码","Key password")}/>}
        {busy&&<small role="status">{t("正在连接 GitHub…","Connecting to GitHub…")}</small>}
        {!make&&<div className="key-actions">
          <button type="button" disabled={busy} onClick={()=>go("create")}>{t("创建空间","Create a space")}</button>
          <label><FileKey2 size={16}/>{t("导入钥匙","Import key")}<input type="file" accept=".key,.txt" onChange={async e=>{
            const file=e.target.files?.[0];e.target.value="";
            if(!file||busy)return;
            if(file.size>1024){setError(errors.format[zh?0:1]);return;}
            const value=normalizeEntry(await file.text());setKey(value);setPassword("");setError("");
            if(!value.startsWith("mx1."))void submit(value);
          }}/></label>
        </div>}
      </form>}
      {error&&<p className="key-error" role="alert">{error}</p>}
    </section>
  </main>;
}
