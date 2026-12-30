## Why

Windows x64 离线宿主能否以 AOT 机器码运行，仍需验证。

## What Changes

- Windows 固定使用项目的 Bun 1.5.0；x64 离线打包强制 AOT，禁止回退普通构建。
- 使用调用者指定的 SDK ZIP，不区分普通版与 AOT 版，不覆盖现用 SDK。

## Capabilities

### Modified Capabilities

- `aireq-contract-design`：Windows x64 离线发布的强制 AOT 构建与运行验收。

## Impact

仅影响本地工具链和离线构建，不改前端、接口或部署数据结构。
