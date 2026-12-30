export function guideUrl() {
  // Neither hash keys nor OAuth query parameters belong in a prompt.
  return new URL("./mory.md", location.href).href;
}

export function spacePrompt(repo: string, idea: string, zh: boolean, share = false) {
  const action = repo
    ? (zh ? "修改我的空间 " : "edit my existing space ") +
      (share ? new URL("./#s=" + repo, location.href).href : "https://github.com/" + repo)
    : share ? (zh ? "新建公开展示" : "create a new public showcase")
    : (zh ? "新建私有空间" : "create a new private space");
  const request = idea.trim() || (zh ? "请先问我具体需求。" : "Ask me what I want first.");
  return zh
    ? "请先阅读 " + guideUrl() + " ，按指南帮我" + action + "。\n" + request
    : "Read " + guideUrl() + " and follow it to " + action + ".\n" + request;
}
