# viaim 企业电子名片

在企业飞书中授权登录后，工作台自动读取本人通讯录中已获授权的姓名、职位、企业邮箱、手机号和办公地区。员工可维护自己的名片，下载 @2×、@3×、@4× PNG，并创建有有效期的公开或加密链接。

## 公网名片与分享

同事打开 [原 GitHub Pages 入口](https://visiondesignlab.github.io/viaim-business-card/)，会进入 [企业名片服务](https://cards.viaim.pages.dev/)。飞书授权后自动载入本人已授权的资料，可生成 PNG、创建公开或带提取码的分享、设置有效期和撤销链接。[手动填写版](https://visiondesignlab.github.io/viaim-business-card/manual/) 仍可读取同一浏览器内原有的本地资料。

生产服务使用独立的 Cloudflare Worker 和 D1，名称均为 `viaim-business-card`。Worker 完成 OAuth、会话校验、资料和分享读写，浏览器负责 PNG 绘制。员工资料、凭据和名片快照加密保存在 D1。飞书登记的重定向 URL 为 `https://cards.viaim.pages.dev/auth/callback`。

更新 Worker 前，使用有目标账户权限的 Wrangler 身份，运行 `npm ci`、`npm run build:worker` 和 `wrangler deploy --config cloud/wrangler.jsonc`。D1 初始结构见 `cloud/schema.sql`。Worker 的 Secrets 包含 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_TENANT_KEY`、`FEISHU_USER_SCOPES`、`CARD_EMAIL_DOMAIN` 和独立的 32 字节 base64url `CARD_DATA_KEY`。恢复 D1 时需配套恢复原密钥。品牌入口由 Cloudflare Pages 项目 `viaim` 的 `cards` 分支别名提供。生产环境和预览环境的 `CARD` 服务绑定均指向名片 Worker。入口代码为 `cloud/branded-pages/_worker.js`，修改后用 `wrangler pages deploy cloud/branded-pages --project-name viaim --branch cards` 发布，并以 `--branch main` 更新根地址跳转。变更域名需同步更新飞书回调和 GitHub Pages 入口。

推送到 `main` 后，GitHub Actions 运行 `npm run build:pages`，发布入口及手动填写版。Worker 的发布独立进行。

## 本地演示

需要 Node.js 22.13+。

```sh
npm ci
npm run demo
```

打开 [本地工作台](http://127.0.0.1:4187/)。演示仅监听本机，使用虚构员工资料。服务重启后，已提交的演示名片会清空。本机浏览器保留未提交的草稿。

## 本机飞书账号试用

在已经登录公司飞书的电脑上运行 `npm run feishu:local`，打开 [本机飞书登录](http://127.0.0.1:4189/)。点击「前往飞书授权」后会打开授权页，完成后名片工作台自动登录并读取本人资料。试用会话和已提交的名片保存在进程内，服务重启后需重新授权。未提交的草稿按账号存储在当前浏览器。

## 飞书正式环境

员工在普通浏览器打开名片网址，点「使用飞书账号登录」，在飞书官方页面完成账号授权。企业管理员统一配置一次飞书应用，并将可用范围覆盖使用名片的员工。

1. 在公司指定的现有飞书应用中配置站点 HTTPS 地址，并在安全设置中登记 `https://<名片域名>/auth/callback`，将应用发布到可用员工范围。[飞书免登文档](https://open.feishu.cn/document/client-docs/build-login-free-system-)
2. 配置用户身份权限 `contact:contact.base:readonly`、`contact:user.base:readonly`、`contact:user.employee:readonly` 和 `contact:user.phone:readonly`。其中 `contact:contact.base:readonly` 允许查询通讯录用户详情，`contact:user.employee:readonly` 允许读取详情中的职位等字段。如需同步普通邮箱字段，可配置 `contact:user.email:readonly` 并将它加入 `FEISHU_USER_SCOPES`。环境变量应与已发布的应用权限一致。服务端优先读取已登录用户授权的通讯录数据，应用身份可补充其已有权限可用的字段。[飞书通讯录接口](https://open.feishu.cn/document/server-docs/contact-v3/user/get)
3. 复制 `.env.example` 为 `.env`，填写站点 HTTPS 地址、飞书应用和租户凭证、数据加密密钥。使用 `npm start` 启动，并让 HTTPS 反向代理保留站点 Host 请求头。飞书会话在服务端有效期内加密保存。将 SQLite 放在持久目录并备份数据和密钥。
4. 预览和导出均由服务端渲染。在服务器安装支持中文的字体例如 Noto Sans CJK SC。可设置 `CARD_FONT_REGULAR` 和 `CARD_FONT_MEDIUM`，让渲染使用服务器已有的 OPPO Sans 字体。

## 地址与职位词库

办公地址定义在 `config.offices.json`。按飞书工作城市匹配首个办公地址，合肥总部用于无匹配城市的默认项。员工可选多个地址并调整顺序。国内版用中文地址，海外版用英文地址。预览颜色与动效为编辑器显示设置。

`config.job-titles.json` 保存中文职务和英文职务的映射。2026 年 12 月 11 日，从当前飞书账号可访问的根部门和 42 个子部门的员工记录汇总了 101 个已填写的不同职务。职务列表接口仍需应用和数据权限。公司有正式英文职务时，可直接更新映射。工作台按名片上的当前中文职务自动查找英文对应，更新词库后重启服务。[飞书职务词库接口](https://open.feishu.cn/document/contact-v3/job_title/list)

## 卡片输出与分享

- 姓名拼音按中文姓名生成，英文姓名和中文职位可手动调整。联系电话最多三组，支持区号选择、手动输入国际区号和自动分隔。
- 名片可放一个二维码。微信二维码在浏览器解码后重绘，未填写协议的网址默认补全 HTTPS。下载和创建分享链接需要填写联系电话、办公地址和二维码。
- 外部分享会保存创建时的名片内容，默认公开访问，也可以创建带提取码的加密链接。分享可以设置有效期并随时撤销。
- 名片基准宽度 326 px。员工可导出宽度为 652、978 和 1304 px 的 PNG，访客下载固定为 978 px（@3×）。名片高度随内容变化。
- 页面使用 Oliur Cards 的 MIT 浅色设计令牌，按钮、卡片、分段控制、表单和弹窗沿用组件样式，下拉基于 Cards Select 与 Radix。[Cards 官方仓库](https://github.com/oliur/cards)
