# LINUX DO 话题过滤器

用于 [LINUX DO](https://linux.do/) 的 Tampermonkey 用户脚本。

## 安装

1. 安装并启用 [Tampermonkey](https://www.tampermonkey.net/)。
2. [点击安装脚本](https://raw.githubusercontent.com/xiaolatiao-dev/linux-do-topic-filter/main/linux-do-topic-filter.user.js)，在 Tampermonkey 中确认安装。
3. 刷新 LINUX DO，点击右下角“话题过滤”设置规则。

已有本地版本的用户可用此版本覆盖更新；保留原有脚本名称、namespace 和配置存储键。

## 功能

| 范围 | 过滤条件 |
| --- | --- |
| 话题列表 | 标题、标签、发帖人包含/排除多个正则；权限等级；回复数、首帖点赞数、累计点赞数上下限 |
| 内容页首帖和跟帖 | 正文包含/排除多个正则；字符数、该条帖子的点赞数上下限 |
| 内容页跟帖 | 回复者包含/排除多个正则，仅作用于第 2 楼起的回复 |

支持完全隐藏或马赛克点击展示、动态加载、配置保存。设置面板提供分区折叠、活跃项摘要、“仅显示已设置”和空范围收纳。

## 规则语义

- 普通写法忽略大小写；支持 /表达式/i。Enter 添加一条规则，支持粘贴多行；逗号不是分隔符。
- 同一包含字段匹配任意一条即可；排除命中任意一条即过滤。包含与排除同时设置时，必须满足包含且不命中排除；不同筛选条件同时满足。
- 留空表示不限；数值范围包含边界，仅接受非负整数。
- 发帖人/回复者匹配用户名而非昵称，不加 @。未知作者在启用包含规则时不通过。
- 内容按正文纯文本匹配和计数：去掉首尾空白，内部空白计入；图片不计字符。点赞不含其他表情反应。
- 话题列表与内容页规则互相独立。点赞数据尚未获取时，暂不按缺失项过滤。
- 清空全部只修改草稿；保存才生效，取消不会写入。

## 数据与网络

脚本读取页面 DOM、页面预载数据以及网站本身已有 JSON 响应，不主动补发 HTTP 数据请求，不上传过滤规则。配置保存在 Tampermonkey 本地存储中。

本发布版设置了 GitHub updateURL/downloadURL；Tampermonkey 自身可能按其更新设置向 GitHub 检查和下载更新。这与脚本运行时不额外请求话题/帖子数据是两回事。

## 版本

- 1.4.4：清理滚动虚拟化残留遮罩，修复内容页点击展示；计数区分内容页与话题列表，明确当前已渲染/已加载范围。
- 1.4.3：首次 GitHub 发布，添加项目、问题反馈和更新地址；过滤行为不变。
- 1.4.2：分区折叠、摘要、仅显示已设置、空范围收纳。
- 1.4.1：修复网站重绘导致马赛克遮罩瞬间扩大而闪烁的问题。
- 1.4.0：话题首帖/累计点赞数及首帖/跟帖内容、字符数、点赞数过滤。

## 开发验证

无需构建或安装依赖，使用 Node.js：

```sh
node --check linux-do-topic-filter.user.js
node linux-do-topic-filter.test.cjs
node linux-do-topic-filter-likes.test.cjs
```

[反馈问题](https://github.com/xiaolatiao-dev/linux-do-topic-filter/issues)
