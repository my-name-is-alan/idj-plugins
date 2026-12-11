# 911爆料 iDuanJu 插件

911爆料的 `idj1` 视频插件独立源码仓库。支持站点主分类、分页列表、搜索、
图文视频混排详情、二级列表和 HLS 多线路播放。

## 插件信息

| 项目 | 值 |
|---|---|
| 插件名称 | 911爆料 |
| 插件 ID | `com.idj.911bl` |
| 当前版本 | `1.0.12` |
| 插件类型 | `video` |
| 源码仓库 | https://github.com/s949492225/911bl |
| 发布仓库 | https://github.com/my-name-is-alan/idj-plugins |
| 最低 App 版本 | `1.6.50` |

> 本插件使用新的独立 ID `com.idj.911bl`。原来的
> `com.idj.fvbxhiqw` 不会自动升级到本插件，需要在 App 中安装新插件，
> 确认正常后再移除旧插件。

## 功能

- 自动读取站点顶部导航，显示「首页」及全部主栏目。
- 与 91Porn 一样使用单一列表流布局，分类切换后滚动到底自动加载下一页。
- 支持首页、分类、搜索和页码分页。
- 详情页按网页结构输出有序的文本、图片和多个视频。
- 图文详情不显示多余的立即播放、选集和播放源；收藏按钮位于标题栏。
- 视频卡片只显示封面和播放按钮，点击后进入 iDuanJu 现有播放器。
- 支持 DPlayer `video.urls` 多线路备用地址。
- 支持 `vojggi.cn` 与 `biacea.cn` 图片 CDN 的 AES-128-CBC 加密封面。
- 支持 `detail({ mode: "list" })` 二级列表，子条目可以继续打开列表或详情。
- 二级列表只收录正文中的主要合集条目，不再混入无封面的站内“热门推荐”。
- 过滤广告、赞助、推广、站外链接及缺少发布信息的异常卡片。
- 合并同一天内标题主题前缀相同的连续事件卡片，避免首页出现原帖与后续稿重复。
- 每 2 小时读取固定发布页 `911bla.com`，自动发现当前与备份线路，并优先使用已授权的 `bet.*` 入口。
- 已授权线路不可用时，自动尝试 CloudFront 固定线路和 `blw66.com` 品牌线路。
- 站点轮换到新的根域名后，可在「插件详情 → 可访问的域名」添加该域名；插件重载时会立即重新发现，无需等待下一次定时检查。
- 发布页发现的新线路未授权时，由 App 弹窗一键允许 `*.主域名`（例如 `*.pvopgbrm.cc`），授权后任意子域名可复用，并自动原地重试。
- 兼容审计确认的图片和 HLS 媒体域名。
- 白名单只包含插件实际访问的页面、图片和媒体域名，不包含站内广告、统计或外部跳转域名。

## 安装

### 手动安装

1. 下载本仓库中的 `911bl.idjplugin`。
2. 在 iDuanJu App 打开「我的 → 插件管理」。
3. 导入插件包。
4. 在「片源管理」中启用成人内容后，即可看到「911爆料」。

### 订阅安装

将以下地址添加到 iDuanJu 插件订阅：

```text
https://my-name-is-alan.github.io/idj-plugins/subscription.json
```

发布包地址：

```text
https://my-name-is-alan.github.io/idj-plugins/packages/911bl.idjplugin
```

插件包是未压缩的 JSON：

```json
{
  "manifest": {},
  "files": {
    "main.js": "..."
  }
}
```

## 仓库文件

- `911bl.main.js`：带完整维护注释的插件源码
- `911bl.manifest.json`：可读插件清单
- `911bl.idjplugin`：可直接导入的发布包
- `scripts/pack.mjs`：计算 SHA-256 integrity 并生成发布包
- `tests/plugin.test.mjs`：首页、分类、搜索、分页、广告过滤、详情顺序、图片解密、二级列表和播放测试
- `tests/domain-*.test.mjs`：域名发布页解析、授权线路选择和固定线路回退测试
- `tests/live.test.mjs`：针对线上站点的分类、搜索、分页、富详情、二级列表和 HLS 播放测试

## 开发与验收

```bash
npm ci
npm test
npm run test:live
npm run test:live:paging
npm run pack
git diff --exit-code
```

建议同时在 iDuanJu iOS / Android / 桌面端确认：

1. 首页分类顺序与站点顶部导航一致。
2. 首页显示为与 91Porn 相同的单一列表流，并能在滚动到底时自动加载下一页。
3. 列表中不出现广告、博彩、赞助和缺少发布信息的异常卡片。
4. 富图文详情按文字、图片、视频顺序展示，收藏按钮位于标题栏。
5. 图文详情不显示立即播放、选集和播放源；普通视频插件的原有布局不受影响。
6. 二级列表可以继续打开下级列表或普通详情，并支持逐级返回。
7. 多个视频分别显示封面，点击后进入现有播放器并实际播放。

## 隐私与权限

- 插件只请求域名发布页、站点 HTML、图片和媒体地址；轮换线路需要在 manifest 中声明，或由用户在插件详情中手动授权。
- 当前插件不读取 Cookie、账号密码或其他插件的数据。
- 图片解密仅声明参数，由 App 原生完成有大小限制的解密处理。
- 站点内容可能包含成人内容，请遵守所在地法律法规和站点服务条款。

## 发布流程

源码验收通过后，执行：

```bash
npm run pack
```

然后将 `911bl.idjplugin` 提交到
[my-name-is-alan/idj-plugins](https://github.com/my-name-is-alan/idj-plugins)
的 `packages/` 目录，并重新生成 `subscription.json` 与插件展示页。
