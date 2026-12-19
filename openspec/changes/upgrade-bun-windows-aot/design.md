## Decisions

- 复用 SDK 的宿主编译器来保留内嵌资源和插件解析能力。Windows x64 发布必须传递 AOT 选项；不修改 SDK ZIP，不改变 Linux 构建。
- 使用隔离目录和本机回环端口启动解压后的程序。涉及模型时只连本地 VidaiMock，不连接真实模型。
