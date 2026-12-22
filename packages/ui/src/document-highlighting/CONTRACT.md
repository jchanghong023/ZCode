# document-highlighting

需求文档语法与主题的唯一资源范围：Markdown、JSON、YAML 和 GitHub Light / Dark。纯文本不请求语法；未保留语言仍原样展示。

`index.ts` 提供语言与旧设置归一化，`bundle.ts` 通过 Shiki 官方 `createBundledHighlighter` 创建受限 bundle。Bun 开发和生产构建均将第三方库的 Shiki 根入口解析到该 bundle；`shiki/core`、单个语法和主题保持官方入口。当前 AIReq Web 不启动独立的 diff worker。

Web 按需从同源地址加载 Oniguruma 二进制资产，不将字节内联为 JavaScript。保留现行渲染缓存。旧主题在既有设置读写入口归一化；文件／patch 明确指定受支持语言或 text，不让库按扩展名请求未保留的语法。
[构建与发布](../../../../README.md#构建与发布)说明如何核验发布产物。
