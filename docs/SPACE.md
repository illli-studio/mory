# Mory 个人空间

## 一把连接钥匙

首页粘贴钥匙或公开链接即可自动连接，也可以导入 mory.key。加密钥匙需输入密码。无需安装 CLI。专属链接 #create=OWNER/REPO 直接进入私有授权，跳过匿名仓库探测。公开空间用 #s=OWNER/REPO。

### 公开仓库

公开展示的作者可在设置中点击「我是作者，获取编辑钥匙」，或使用 #edit=OWNER/REPO。授权可写的单仓库令牌并设置密码后，保存唯一的个人编辑钥匙。发布只更新前端文件，公开空间 SDK 始终只读。复制给 AI 的是公开链接或私有仓库地址，不含凭证。

公开钥匙就是 OWNER/REPO，也支持粘贴 GitHub 仓库地址。已部署站点的分享链接采用站点根地址加 #s=OWNER/REPO。本机链接仅供预览，跨设备请使用部署后的网址。公开链接不携带凭证。公开模式匿名读取 mory/ 下的前端文件 和可选的 mory/memories.json，禁止 SDK 写入及网页发布。前台每五分钟检查更新。GitHub 匿名 API 限流时，公开空间会从 raw.githubusercontent.com 读取默认分支的公开文件，按 HTML、CSS 和模块中的静态引用发现资源。仅在运行时动态拼接的资源路径需要在 HTML 中预加载，备用地址的文件可能有缓存延迟。私人空间不会使用备用地址。公开链接只接受仓库名，不能在链接中填写私人钥匙。

创建时可选择「公开展示」。请单独创建展示仓库，只提交可公开的内容。公开仓库的文件与历史可被所有人读取。即使页面过滤了标为私有的记录，也无法隐藏已公开提交的内容。请勿把已有私人仓库转为公开。

### 私有仓库

1. 在 Mory 首页选择「创建空间」，输入需求，点「复制给 AI」，发给有 GitHub 权限的编程 AI。消息只包含需求、任务类型和当前站点的 mory.md 指南链接。外部 AI 无法访问本机时，请附上同名文件。AI 会收到建立专用私有仓库、只提交前端项目文件 和返回制钥匙链接的要求。已有仓库可从「连接已有仓库」进入。
2. 在自己信任的 Mory 站点打开链接。制钥匙入口为站点根地址加 #create=OWNER/REPO，链接只包含仓库名。仅在 GitHub 官方页面创建细粒度令牌，选择上述单个私有仓库，授予 Contents 读写权限。新建私人钥匙默认加密。先设置至少 10 个字符的密码，再把令牌填入 Mory 页面，验证后复制连接钥匙或下载 mory.key，加密钥匙可以复制为带站点域名的私人网址（#k= 加密钥匙），打开后输入密码。请勿转发私人网址。未加密的私人钥匙只支持文件或首页输入。只读令牌可能通过加载检查，但无法保存修改。
3. 其他设备打开受信任的 Mory HTTPS 站点，粘贴或导入同一把钥匙即可。必须能访问 api.github.com。未加密的钥匙包含完整访问权限。可在制钥匙时设置密码保护导出的钥匙。登录后解锁的凭据保存在当前标签页的 sessionStorage，公共设备上用设置里的退出按钮清除它。令牌到期或泄露后去 GitHub 撤销，再为原仓库连接。不要在聊天、仓库或截图中泄露钥匙，不要把未加密钥匙放入网址。
4. 在空间右上角打开设置，点「复制给 AI」。AI 已有 GitHub 权限时可直接更新页面。否则下载项目 ZIP 给 AI，保留版本注释，取回同格式文件 后在「通过文件修改」里发布。发布和记忆写入使用当前连接，不向 AI 传递钥匙。新页面能通过 SDK 读写记忆，只发布自己信任的代码。
5. 钥匙模式直接读取私有仓库默认分支的 mory/space.html 与 mory/memories.json，不与浏览器 IndexedDB 或本机 SQLite 合并。应用通过 Git 树和文件版本加载，记忆使用单文件格式。大文件仍受 GitHub 接口和设备内存限制。首次写入会创建记忆文件。每次成功写入都会产生 Git 历史，删除记忆不会清理旧提交。钥匙密码仅保护导出的钥匙，仓库文件未加密。前台每约 90 秒检查一次版本，未变更时复用现有页面和数据。收到 GitHub 限流响应后暂停访问，到恢复时间再检查，写入需手动重试。不同设备上的运行中应用可以重新调用 SDK 获取最新数据。
6. 托管时只部署 apps/web/dist 的内容到 HTTPS 站点根目录。所有用户都可以使用相同的静态前端，凭据和私有仓库数据不属于部署产物。localhost 链接只对运行该服务的设备有效。

### 可选的 GitHub App 登录

任何设备都不需要安装或登录本地 GitHub CLI。纯静态部署支持手动授权，GitHub 链接预填目标所有者和 Contents 权限，用户选择专用私有仓库后在 Mory 页面粘贴新令牌，自动生成连接钥匙。点击「保存钥匙并进入」即可下载文件并打开空间。匿名接口限流不会阻止进入此流程。

若要支持浏览器直接授权，可使用 Cloudflare Pages，以 apps/web 为项目根，dist 为构建输出，并部署 functions/api/mory-auth.js。GitHub App 配置仓库 Contents 读写权限，仅安装到指定仓库。将回调地址设为站点 HTTPS 根网址（含末尾斜杠）。Pages 环境设置 MORY_ORIGIN（无末尾斜杠）、MORY_CLIENT_ID、MORY_APP_SLUG 与加密的 MORY_CLIENT_SECRET。仅在受信任的生产域名上配置密钥，不放进前端或仓库。未配置时自动显示纯静态流程。

GitHub App 登录使用 state 和 PKCE。用户授权仅在当前浏览器标签页中有效，过期后重新授权。不会把 GitHub App 的访问令牌打包成可分享的钥匙。需要跨设备复用凭证时，可选择「获取跨设备连接钥匙」。

## 应用约定

入口为 mory/space.html，保留完整 body 和 html 闭合标签。可使用独立 CSS、JS、ES 模块、图片、字体、音视频以及 assets/ 下的静态 JSON、CSV、TXT。使用相对路径，根路径 / 对应 mory/。框架请先构建到静态文件，不要提交 node_modules。支持静态模块引用和带字面量的动态 import。应用在隔离 iframe 中运行，外部请求、浏览器存储和服务端代码不可用。页面全屏，右上角预留 64px。

例如 mory/space.html 依次引用 <link rel="stylesheet" href="./style.css">、<script src="/mory-sdk.js"></script> 和 <script type="module" src="./app.js"></script>。CSS 可引用 url(./assets/photo.jpg)，JS 可使用 fetch("./assets/data.json")。所有可加载文件都会进入空间沙箱，请勿把隐私数据或凭证放在前端资源中。

设置中下载项目 ZIP，解压后根目录为 space.html。保留入口末尾版本注释，按原结构打包上传。更新以一次非强制提交发布，未包含的文件不会删除。若需删除旧资源，请通过 GitHub 提交。


在应用脚本前加载 `<script src="/mory-sdk.js"></script>`。先等待 `await mory.ready()`。使用稳定的应用标签，分页读取，每页最多 100 条。保留旧版本的标签、记录 ID 和字段含义。

```js
await mory.ready()
const { memories, total } = await mory.list({ tag: "my-journal", limit: 50, offset: 0 })
// 在编辑开始时标记草稿，保存成功或放弃后解除。保存失败时保留草稿。
await mory.setDirty(true)
const note = await mory.remember("初稿", { title: "手记", tags: ["my-journal"] })
await mory.update(note.id, { text: "改好的正文" })
await mory.setDirty(false)
```

用 memory.payload.title、memory.payload.content、memory.fields 读取标题、内容和元数据。其他方法见 apps/web/public/mory-sdk.js。应用自己负责确认删除。如果页面不调用 setDirty，自动更新可能中断编辑。浏览器手动刷新也会丢失未保存的输入。

Mory 根据文件 SHA 判断变化。下载失败或 HTML 不完整时保留本机缓存。缓存只包含页面，不能保证整个站点断网可启动。运行时不会验证应用逻辑，发布错误的脚本后，请从 GitHub 恢复之前的文件并提交。
