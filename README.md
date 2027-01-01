# Cloudflare R2 网盘（文件库）— 项目交接文档

一个部署在 **Cloudflare Pages + Pages Functions + R2** 上的轻量在线文件库。
前端是**零依赖、无构建**的单文件 `index.html`；后端是 `functions/` 下的 Pages Functions。
本仓库由 [longern/FlareDrive](https://github.com/longern/FlareDrive) 汉化/增强而来，增加了多管理员目录权限、游客上传、文件夹递归删除、删除需登录等能力。

- 线上站点：https://uploader.gwjcfls.top
- GitHub 仓库：https://github.com/gwjcfls/Cloudflare-R2-oss （`main` 分支）
- 维护账号：`gwjcfls`
- 当前最新提交：见本文末尾「提交记录」；接手前请先 `git log -1` 确认。

> **给接手的 AI / 开发者：** 先读本文件「快速上手」与「给 AI 的修改指南」两节，再改代码。前端 95% 的逻辑都在 `index.html` 一个文件里；后端改动集中在 `functions/` 与 `utils/`。

---

## 1. 快速上手

### 项目结构

```
.
├── index.html                  # 整个前端（内联 CSS + JS + SVG 图标，约 1500 行，无任何外部依赖）
├── _headers                    # Cloudflare Pages 静态资源缓存规则
├── 404.html                    # 404 时跳回首页
├── robots.txt                  # 禁止搜索引擎抓取
├── assets/
│   ├── favicon.png             # 192×192 站点图标
│   ├── homescreen.png          # 512×512 PWA / iOS 图标
│   └── manifest.json           # PWA manifest
├── functions/                  # Cloudflare Pages Functions（后端 API，路由即文件路径）
│   ├── api/
│   │   ├── buckets.ts          # R2 桶列表 / 当前桶解析（S3 API 代理）
│   │   ├── children/[[path]].ts        # 目录列表 GET
│   │   └── write/
│   │       ├── items/[[path]].ts       # 上传/复制/删除/分片上传（核心写接口）
│   │       ├── s3/[[path]].ts          # S3 协议代理（带签名转发到 R2 S3 端点）
│   │       └── test/[[path]].ts        # 权限测试接口 GET 返回 "access"
│   └── raw/[[path]].ts          # 文件访问：普通文件 302 直连 R2 公网地址，缩略图代理+长缓存
├── utils/
│   ├── auth.ts                 # Basic 账号 + 目录授权校验
│   ├── bucket.ts               # 解析请求对应的 R2 桶与路径
│   └── s3.ts                   # 自实现 AWS SigV4（UNSIGNED-PAYLOAD）签名客户端
├── package.json                # 仅有 wrangler / workers-types 开发依赖
├── package-lock.json
├── tsconfig.json               # 路径别名 @/* -> ./*
└── README.md                   # 本文件
```

### 本地开发

```bash
npm install
npm run dev
# 等价于 wrangler pages dev . --r2 BUCKET
```

- 前端是纯静态文件，不需要打包；改完 `index.html` 刷新即可（用 `npm run dev` 时建议强刷）。
- `functions/*.ts` 由 Cloudflare Pages/Functions 运行时编译，本地由 wrangler 负责；
  `@cloudflare/workers-types` 提供类型，`tsconfig.json` 里配置了 `@/*` 别名。
- 本地运行还需要按需配置环境变量（见下一节）。

---

## 2. 部署与环境变量

部署方式：Cloudflare Pages 连接 GitHub 仓库，推送到 `main` 后自动构建部署；
前端静态文件 + `functions/` 目录一起发布。

### 必填

| 名称 | 说明 |
| --- | --- |
| `BUCKET` | R2 存储桶绑定（Pages → 设置 → 函数 → R2 存储桶绑定，变量名必须为 `BUCKET`） |
| `PUBURL` | R2 存储桶的**公开访问 URL**（桶需开启公开访问，如 `https://pub-xxxx.r2.dev` 或自定义域名） |
| `GUEST` | 游客可**上传**的目录前缀，例如 `public/`；多个用英文逗号分隔；`*` 表示所有目录 |

### 账号（可多个）

环境变量名就是 `账号:密码`，值为该账号可写入的目录前缀（逗号分隔，**不要带首尾空格/逗号**）：

| 变量名 | 值（示例） |
| --- | --- |
| `admin:123456` | `*` |
| `user1:123456` | `user1/,userPublic/` |

- 值为 `*` 表示所有目录。
- 账号/密码建议使用 ASCII 字符（服务端用 `atob` 解析 Basic 认证，与 env key 直接匹配）。

### 可选（仅 `/api/buckets`、`/api/write/s3/` 用到）

| 名称 | 说明 |
| --- | --- |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | R2 S3 API 凭据 |
| `CF_ACCOUNT_ID` | Cloudflare 账户 ID |

### 自定义域名 / 多桶

`utils/bucket.ts` 会用主机名第一段作为环境变量名选择绑定，例如
`uploader.gwjcfls.top` → 查找绑定 `uploader`，找不到则回退 `BUCKET`。因此可以通过给不同子域配置不同 R2 绑定来实现多网盘。

---

## 3. 权限模型（重点）

### 上传（PUT/POST）

- `get_auth_status(context, allowGuest=true)`：
  - 如果设置了 `GUEST`，且请求路径位于 `GUEST` 列出的目录前缀内 → 允许（无需登录）。
  - 缩略图路径 `_$flaredrive$/thumbnails/*` 对游客始终允许（上传图片时前端会顺带传缩略图）。
  - 否则检查 `Authorization: Basic <base64(账号:密码)>`，解码后的账号必须存在于环境变量，且路径命中该账号授权目录（或 `*`）。
- 路径在授权校验前会先 `decodeURIComponent`，因此**中文目录名**也能正常匹配。

### 删除（DELETE）

- `onRequestDelete` 固定调用 `get_auth_status(context, false)`，**即使目录允许游客上传，删除也必须登录**。
- 未登录返回 `401` + `WWW-Authenticate: Basic realm="需要登录"`；前端收到 401 会弹出登录框，登录后自动重试。

### 文件夹与递归删除

- R2 没有真正的目录，本项目管理约定用对象 `<目录>/_$folder$` 作为文件夹标记。
- 前端删除文件夹时发送 `DELETE /api/write/items/<folder>/_$folder$`。
- 后端发现路径以 `/_$folder$` 结尾时，会 `list` 该前缀下所有对象（分页 `cursor`，每批并发 50 个 delete）**递归删除**，包括子目录内容与标记本身，返回 `{ "deleted": n }`。
- 文件夹列表来自 R2 `list` 的 `delimitedPrefixes`，标记对象不会展示在文件列表中。

### 已知安全边界（继承自上游，接手时注意）

- `POST /api/write/items/...?...uploads`（创建分片）与 `?uploadId=`（完成分片）目前**没有**调用权限校验；前端会带 Authorization，但服务端未校验。若担心被滥用，建议补上 `get_auth_status`。
- `/api/buckets`、`/api/write/s3/` 没有登录校验（上游设计，属于管理/调试能力）。对外暴露时建议用 Cloudflare Access 或移除。
- 前端把 Basic 凭据存在 `localStorage.fd_auth`，属于明文 Base64，不是强安全方案；不要用于高敏感数据。
- `/raw/` 正常文件 302 到 `PUBURL`，因此 R2 桶必须保持公开访问；这本身也意味着知道对象地址即可访问文件。如需私密访问需改造此接口。

---

## 4. API 一览

| 方法 | 路径 | 认证 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/children/<path>` | 无 | 列出目录。返回 `{ value: [{key,size,uploaded,httpMetadata,customMetadata}], folders: string[] }`。过滤 `/_$folder$` 标记；根目录隐藏 `_$flaredrive$/`。 |
| GET | `/raw/<path>` | 无 | 普通文件：`302` 到 `PUBURL/<path>`；`_$flaredrive$/thumbnails/` 前缀：代理返回并设 `Cache-Control: public, max-age=31536000, immutable`。 |
| PUT | `/api/write/items/<path>` | 需授权（游客仅限 GUEST 目录） | 上传 / 复制 / 建文件夹标记。支持 `x-amz-copy-source`（值为 URL 编码的源 key）做服务端复制；`fd-thumbnail` 写入 customMetadata；保留 `content-type`。 |
| DELETE | `/api/write/items/<path>` | **必须登录** | 删除单个对象；路径以 `/_$folder$` 结尾时递归删除前缀下所有对象。 |
| POST | `/api/write/items/<path>?uploads` | 见「已知安全边界」 | 开始分片上传，返回 `{key, uploadId}`。 |
| PUT | `/api/write/items/<path>?uploadId=&partNumber=` | 需授权 | 上传一个分片（需登录/授权，因为走 onRequestPut）。 |
| POST | `/api/write/items/<path>?uploadId=` | 见「已知安全边界」 | 完成分片，body 为 `{parts:[{partNumber,etag}]}`。 |
| GET | `/api/write/test/<path>` | 需授权 | 返回 `access`，用于调试权限。 |
| GET | `/api/buckets` | 无 | 列出账户下 R2 桶（S3 XML）。`?current` 按 `_$flaredrive$/CNAME` 映射反查当前桶。 |
| 任意 | `/api/write/s3/<path>` | 无 | 带 SigV4 签名转发 S3 请求到 R2 S3 端点。 |

### 缩略图约定

- 上传图片或 `video/mp4` 时，前端用 canvas 生成 144×144 PNG 缩略图；
- 计算缩略图 SHA-1（hex）作为文件名，上传到 `_$flaredrive$/thumbnails/<digest>.png`；
- 主文件上传时通过请求头 `fd-thumbnail: <digest>` 记录到对象 customMetadata；
- 列表返回 `customMetadata.thumbnail`，前端据此请求 `/raw/_$flaredrive$/thumbnails/<digest>.png`；
- 缩略图路径游客可写（上传时），删除需登录。

### 分片上传

- 前端阈值：`SIZE_LIMIT = 100 * 1000 * 1000`（约 100MB），超过走分片。
- 流程：POST `?uploads` 创建 → 逐块 PUT `?uploadId=...&partNumber=N`（XHR 带进度）→ POST `?uploadId=...` 完成。

---

## 5. 前端说明（`index.html`）

### 技术形态

- 单个 HTML 文件，全部 CSS 内联在 `<style>`，全部 JS 内联在末尾 `<script>`（**不使用 Vue/React/axios 等任何库，无构建步骤**）。
- 图标均为内联 SVG；站点图标在 `assets/`。
- 深色模式：CSS 变量 + `@media (prefers-color-scheme: dark)`。
- PWA：`assets/manifest.json`，可添加到主屏幕。

### 界面与交互

- 顶栏：品牌、面包屑（点击上级目录返回，当前层不可点）、搜索框（当前目录前端过滤）、排序菜单、粘贴按钮（剪贴板有文件时显示）。
- 文件网格：文件夹与文件卡片；图片/视频优先显示缩略图；文件卡片显示大小 + 日期（`YYYY-MM-DD`）。
- 排序菜单：名称 A→Z、大小 小→大/大→小、时间 新→旧/旧→新。**排序只作用于当前目录文件；文件夹始终按名称排序；刷新后恢复默认「名称 A→Z」**。
- 文件操作：点击文件在新标签打开 `/raw/<key>` 预览；右键或卡片右上角「⋯」菜单：重命名、下载、复制（设置剪贴板）、复制链接、删除。
- 文件夹操作：点击进入；「⋯」菜单：复制链接、删除（递归）。
- 上传：右下角 FAB → 弹出面板（拍照上传 / 图片视频 / 文件 / 新建文件夹）；支持拖拽上传；串行队列 + 进度条；上传后自动刷新列表。
- 新建文件夹/重命名/粘贴：PUT 空 body 到目标 key（文件夹写 `.../<name>/_$folder$`）；复制/重命名用 `x-amz-copy-source` 服务端复制后按需删除源。
- 登录：写操作收到 401 时弹出登录框，账号密码 Base64 后存 `localStorage.fd_auth`，重试请求。取消登录则操作失败并 Toast 提示。
- 深链接：当前目录同步到 URL 参数 `?p=<path>/`，支持刷新和浏览器前进/后退（`popstate`）。
- 模态框、上传面板、Toast、右键/排序 popover 都做了窗口边界夹取（`openPopover` 根据视口尺寸定位）。

### 关键代码位置（在 `index.html` 的 `<script>` 内搜索函数名）

| 功能 | 函数 |
| --- | --- |
| 全局状态 `S`（files/folders/cwd/loading/search/order/clipboard/uploading/queue） | `const S = {...}` |
| 路径逐段编码（所有 API URL 用它） | `encodePath()` |
| 目录加载 | `loadFiles()` → `render()` → `renderBreadcrumb()` |
| 过滤/排序 | `visible()` |
| 进入目录/面包屑跳转 | `go(path)`、`renderBreadcrumb()` |
| 鉴权请求（401 弹登录并重试） | `fetchJSON()`、`authedXhr()`、`promptLogin()`、`submitLogin()` |
| 上传（缩略图/分片/队列） | `generateThumbnail()`、`blobDigest()`、`multipartUpload()`、`processQueue()`、`uploadFiles()` |
| 文件操作 | `renameFile()`、`removeFile()`、`removeFolder()`（递归）、`createFolder()`、`pasteFile()`、`downloadFile()` |
| 右键/排序菜单 | `openFileMenu()`、`openFolderMenu()`、`openSortMenu()`、`buildMenu()`、`openPopover()` |
| 模态框 | `promptText()`、`confirmDialog()`、`openModal()`/`closeModal()` |
| Toast | `toast()` |
| 事件绑定/启动 | `bindEvents()`、`init()` |

> 注意：这些函数是经典脚本的顶层声明，可在 DevTools 直接调用（例如 `go("public/")`、`openModal("loginModal")`）；`S`、`$` 是 `const`，不在 `window` 上。

### 响应式适配（已实现，改动时保持）

| 范围 | 行为 |
| --- | --- |
| ≤760px | 顶栏两行（品牌+搜索+按钮 / 面包屑独占一行），搜索框弹性伸缩，输入框 16px 防止 iOS 聚焦缩放 |
| ≤480px | 文件网格固定 2 列，卡片缩略图 54px，上传面板 2 列 |
| ≤380px | 隐藏品牌文字（仅 Logo），上传面板图标缩小 |
| 横屏且高 ≤560px（手机横屏） | 顶栏单行紧凑（约 47px），卡片/图标/FAB 缩小，上传面板 4 列（高约 110px），弹窗限制高度并内部滚动 |
| ≥1600px | 内容最大宽 1600px，卡片/图标放大 |
| ≥2200px | 内容最大宽 1920px，9 列左右 |
| ≥3000px | 内容最大宽 2400px，卡片图标进一步放大（未缩放 4K/带鱼屏） |
| 全局 | `viewport-fit=cover` + `env(safe-area-inset-*)` 适配刘海屏/手势条；`100dvh` 动态高度；`prefers-reduced-motion` 支持 |

实测过 23 个视口（320×568、360×800、390×844、430×932、568×320、667×375、844×390、932×430、768×1024、1024×768、1024×600、1280×720、1280×800、1366×768、1440×900、1600×900、1920×1080、2048×1536、2560×1080、2560×1440、3440×1440、3840×2160 等），无横向溢出、上传面板与弹窗不超视口。

### 历史踩坑（不要回退）

- 面包屑点击无效过：原因是 `segs.forEach` 里所有回调共享同一个 `acc` 变量，循环结束后都指向当前目录。现在每个面包屑在循环体内用 `const targetPath = segs.slice(0, i + 1).join("/") + "/"` 捕获自己的路径。**修改面包屑时不要再用共享循环变量**。
- 上传简单 PUT 曾丢失 content-type，导致图标/预览类型错误；现在 `onRequestPut` 会保存请求的 `content-type`，复制时继承源对象的 `httpMetadata.contentType`。
- 认证路径曾用未解码 URL 比对，中文目录会匹配失败；现在 `utils/auth.ts` 会先 `decodeURIComponent` 再和 env 里的目录前缀比较。

---

## 6. 后端说明

### `utils/auth.ts`

`get_auth_status(context, allowGuest = true)`：详见「权限模型」。返回布尔值。
- `context.request.url.split("/api/write/items/")[1]` 取路径，解码后匹配。
- 账号 env 变量值按英文逗号拆分，前缀匹配（`dopath.startsWith(dir)`），`*` 为全放行。
- 缩略图路径 `_$flaredrive$/thumbnails/`：游客 block 内允许；已登录用户也直接放行。

### `utils/bucket.ts`

`parseBucketPath(context)` 返回 `[bucketBinding, path]`：
- 主机名第一段作为绑定名（`env[driveid]`），回退 `env.BUCKET`；
- `path` 为 `params.path` 数组 `join("/")` 后 `decodeURIComponent` 的结果。

### `utils/s3.ts`

自实现 `S3Client.s3_fetch(input, init)`：AWS SigV4 签名（`UNSIGNED-PAYLOAD`），用 `crypto.subtle` 做 HMAC-SHA256，
用于 `/api/buckets` 和 `/api/write/s3/` 转发到 `https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com/`。

### 其他

- `functions/api/buckets.ts`：列出桶（解析 XML `<Name>`）；`?current` 通过各桶 `_$flaredrive$/CNAME` 对象反查当前域名对应的桶，并写回该对象（绑定缺失时会报错，属于可选高级功能）。
- `functions/api/write/items/[[path]].ts`：核心写接口。`onRequestPost` 只处理分片创建/完成；`onRequestPut` 先鉴权再处理分片 part、复制、普通上传；`onRequestDelete` 见上。
- `_headers`：
  - `/index.html` → `Cache-Control: public, max-age=0, must-revalidate`
  - `/assets/*` → `Cache-Control: public, max-age=31536000, immutable`
  - 修改前端后页面会立即生效，但 `assets/` 下文件带长缓存（换图建议改名或接受缓存）。

---

## 7. 给 AI 的修改指南

### 常见改动该改哪里

| 需求 | 位置 |
| --- | --- |
| 改界面样式/布局/响应式 | `index.html` 的 `<style>`，响应式规则集中在末尾「响应式适配」段 |
| 加/改前端功能 | `index.html` 末尾 `<script>`，按上表定位函数 |
| 加/改 API 或权限 | `functions/api/**`、`utils/auth.ts` |
| 改目录解析/多桶 | `utils/bucket.ts` |
| 改 S3 相关 | `utils/s3.ts`、`functions/api/buckets.ts`、`functions/api/write/s3/[[path]].ts` |
| 改部署/缓存 | `_headers`、README「部署与环境变量」 |

### 约定

- 前端保持**单文件、零依赖、无构建**，不要引入 Vue/React/打包器（这是本项目当初从 ~2MB 运行时编译优化到 ~50KB 的关键）。
- 所有拼接到 API URL 的路径都用 `encodePath()`（逐段 `encodeURIComponent`）；不要直接字符串拼接原始路径。
- 写请求统一走 `fetchJSON()` / `authedXhr()`，这样 401 会自动弹登录并重试。
- 删除文件夹始终通过 `DELETE .../<folder>/_$folder$` 触发后端递归删除，前端不要自己遍历删除。
- 当前目录用 `?p=` 同步到地址栏；新增导航请走 `go()` 保持 URL 与列表一致。
- 新增文本/属性插入 DOM 时使用 `escapeHtml()`（文件名可能含 `& < > " '`）。
- 修改 `functions/` 后记得 `npm run dev` 或在 Pages 预览验证；纯前端改动只需浏览器刷新。
- 权限相关改动务必同时检查 PUT（可游客）、DELETE（强制登录）、缩略图路径、POST 分片这几个入口。

### 测试现状

- 仓库里**没有**自动化测试套件。
- 之前验证响应式/面包屑/排序的方法是：起一个本地 mock HTTP 服务（静态提供 `index.html`，mock `/api/children/` 返回测试目录数据），用无头 Edge/Chrome + CDP 脚本检查各视口是否溢出、面包屑能否返回上级、排序结果等；这些临时脚本未提交进仓库。如果继续做前端改动，建议按同样思路补回测试。
- 后端接口可用 `wrangler pages dev` + 本地 R2 模拟绑定手工测试。

### 待办/可扩展方向（未实现，按需）

- 记住排序偏好（localStorage）或让文件夹也参与时间/大小排序。
- 游客界面隐藏删除按钮（目前点击删除时弹登录框）。
- 补上 POST 分片接口的鉴权、以及 `/api/buckets`、`/api/write/s3/` 的保护。
- 多选/批量操作、移动文件、搜索全局而非当前目录。
- 删除缩略图时的垃圾回收（当前删除文件不会删缩略图对象）。
- 预览大图/视频的内嵌播放器（目前是打开 `/raw/` 新标签）。

---

## 8. 提交记录

| 提交 | 说明 |
| --- | --- |
| `51a6034` | 前端重写为零依赖单文件；新增卡片网格/面包屑/深色模式/Toast/上传进度/自定义登录弹窗；`/raw/` 302 直连 R2；上传保留 content-type；新增 `_headers`、品牌图标；删除文件夹递归；guest 目录删除需登录；修复中文目录鉴权路径解码 |
| `c0e8cb8` | 排序菜单新增按时间排序（新→旧 / 旧→新） |
| `f515424` | 修复面包屑点击返回上级失效（循环变量闭包共享） |
| `80d2917` | 优化多屏幕比例响应式适配（手机/平板/16:9/16:10/21:9/4K） |
| `1c08dea` | 重写 README 为完整交接文档（代码无变化） |

> 推送方式：`git push origin main`。本机需要配置 GitHub 凭据或使用 `gh auth login`（当前维护账号 `gwjcfls`）。代理参考：`$env:HTTP_PROXY/$env:HTTPS_PROXY = http://127.0.0.1:7897`（按实际环境调整）。
