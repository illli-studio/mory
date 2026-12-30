# Mory | 空间开发指南

按用户消息中的需求和模式创建或修改空间。使用用户的语言回复。需求还不明确时，先问用户想做什么。若没有指定模式，先确认，不要自行公开项目。

## 交付方式

使用本指南原始链接所在目录作为 Mory 站点地址。例如把 https://example.org/mory.md 末尾的 mory.md 去掉，得到 https://example.org/。只使用用户提供的真实站点，缺少地址时向用户确认。用实际仓库名替换下文 OWNER/REPO。

- **新建私有空间 / New private space** — 用已获授权的 GitHub 连接创建专用私有仓库，优先命名 mory，重名时使用新名称。确认仓库为私有，禁止使用公开仓库。推送成功后，回复一个可点击的「打开我的空间」链接，地址为站点地址加 `#create=OWNER/REPO`。用户在 Mory 页面内完成授权。
- **新建公开展示 / New public showcase** — 创建全新的公开展示仓库。不得更改现有仓库的可见性。仅发布适合公开的代码和资源。界面只读，不写入、不删除、不展示私人数据。推送成功后，回复一个可点击的「查看空间」链接，地址为站点地址加 `#s=OWNER/REPO`。提醒作者在空间设置里选择「我是作者，获取编辑钥匙」，不要把编辑钥匙交给 AI 或访客。
- **修改已有空间 / Edit existing space** — 若提供的是公开链接，从 #s=OWNER/REPO 读取仓库名。公开链接只用于定位，不提供写入授权。只修改用户指定的仓库，先看默认分支已有的前端文件。保留数据格式、应用标签、记录 ID、其他功能和仓库可见性。推送后回报提交链接，原钥匙继续有效。若没有仓库权限，请用户从空间设置下载项目 ZIP 给你。按相同格式返回修改后的完整文件，保留 space.html 末尾的 mory-base 版本注释。ZIP 根目录应直接包含 space.html，不要增加外层目录。

只使用已授权的 GitHub 权限。没有权限创建或推送时明确说明，不要声称已发布。不要索要、读取或输出任何令牌、私人钥匙、真实记忆、环境变量或凭证。不得把它们放进链接、代码、日志和提交。不要强推。不要读取或覆盖 mory/memories.json 及其备份。

## 前端项目

- 入口为 `mory/space.html`，UTF-8 编码，包含 body 与闭合的 html。可以是单文件，也可以拆分 CSS、JS 和 ES 模块。使用框架时先构建成浏览器能直接运行的静态产物，不要发布 node_modules、依赖安装步骤、开发服务器或后端。
- 资源放在 mory/ 内，建议用相对路径。例如 style.css、app.js、assets/photo.webp、assets/data.json。支持本地 CSS @import 和 url()、静态 import 和字面量动态 import。使用相对路径加载图片、字体和音视频。静态 JSON、CSV 和 TXT 放在 assets/ 下，用 fetch("./assets/data.json") 读取。公开展示中，仅在运行时使用的静态资源请在入口 HTML 通过 link rel=preload 声明，便于匿名访问限流时发现资源。不要依赖远程资源、CDN、浏览器存储、跨域请求或外部字体。
- 页面运行在隔离 iframe 中。全屏适配手机和桌面，右上角留出 64px 给悬浮设置，不要添加 Mory 工具栏。处理空状态、加载中、网络错误和重试。安全渲染用户文本，删除前确认。
- 在应用脚本前加载 `<script src="/mory-sdk.js"></script>`。SDK 由宿主提供，无需提交。应用启动先等待 mory.ready()，例如在模块脚本内执行。不要让等待 SDK 的逻辑阻塞 iframe 的 load 事件。

## 数据接口

所有用户数据都通过 SDK 读写。用稳定的应用专属标签替换 my-app。分页读取，只操作本应用记录。下面是独立调用示例，请按实际事件调用。

```js
await mory.ready()
const tag = "my-app"
const { memories, total } = await mory.list({ tag, limit: 50, offset: 0 })
// 下一页增加 offset，直至读完 total。单页最多 100 条。
// 记录结构为 { id, payload: { title, content }, tags, fields, capturedAt, updatedAt }
const record = await mory.get(id)
```

仅可写的私有空间可使用以下操作。编辑开始时标记草稿，成功保存或取消后再清除。失败时保留未保存的内容。

```js
await mory.setDirty(true)
await mory.remember(text, { title, tags: [tag], metadata: {} })
await mory.update(id, { text, title })
await mory.forget(id)
await mory.setDirty(false)
```

## 验收和发布

用隔离的测试数据检查桌面、手机、静态资源和 SDK 调用。可写应用还要验证新增、编辑、刷新后保留及确认删除。不要操作真实用户的记忆。只提交 mory/ 下本次应用所需的前端文件，不提交测试数据。测试后推送到默认分支，按上面的交付方式回复。无法验证的部分如实说明。
