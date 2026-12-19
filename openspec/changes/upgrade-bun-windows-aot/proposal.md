## Why

项目使用 Bun 1.5.0，并需要验证 Windows x64 离线宿主能以 AOT 机器码运行。SDK ZIP 不需要区分普通版和 AOT 版。

## What Changes

- Windows 固定 Bun 1.5.0。
- Windows x64 离线打包必须使用 AOT，不允许回退普通构建。
- 使用调用者指定的 SDK ZIP，不覆盖现用 SDK。

## Capabilities

### Modified Capabilities

- `aireq-contract-design`: Windows x64 离线发布的强制 AOT 构建与运行验收。

## Impact

影响本地工具链与离线构建，不改变前端、接口或部署数据结构。
