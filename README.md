# 飞书云文档发布（Obsidian 插件）

把当前 Obsidian Markdown 文件一键发布到飞书云文档。

## 能做什么

- 当前 OB 文件一键发送到飞书云文档
- 第一次发送：新建飞书云文档
- 后续发送：根据 `lark_doc_token` / `lark_doc_url` 覆盖更新原文档
- 同步成功后回写 frontmatter
- 同步后用 `docs +fetch` 回读校验
- 支持本地图片 / 附件插入
- 检测疑似密钥、token、password，默认阻断发布

## 入口

- 左侧按钮：发送到飞书
- 命令面板：`发送当前文件到飞书云文档`
- 默认快捷键：`Cmd + Shift + L`

如果快捷键冲突，请在 Obsidian Hotkeys 里手动绑定。

## 前置依赖

本插件通过本地 `lark-cli` 调飞书，不直接保存飞书密钥。

每台电脑需要先安装并授权：

```bash
npm i -g @larksuite/cli
lark-cli auth login --domain docs,wiki,markdown,drive --recommend
lark-cli auth login --scope "docx:document:readonly"
lark-cli auth status
```

如果发布成功但回读校验提示缺少 `docx:document:readonly`，单独运行上面的第二条授权命令补权限。

插件设置里有「检查 lark-cli 状态」按钮。

## BRAT 安装

1. Obsidian 社区插件安装并启用 BRAT。
2. 命令面板运行：`BRAT: Add a beta plugin`。
3. Repository 填：

```text
joybeachlodge-bryan/feishu-doc-publisher
```

4. 勾选安装后启用。
5. 进入插件设置，点击「检查 lark-cli 状态」。

## 使用

打开一篇 Markdown 文件，点击左侧按钮或按 `Cmd + Shift + L`。

同步成功后，当前文件 frontmatter 会写入：

```yaml
publish_to_lark: true
lark_space: 个人飞书空间
lark_parent_token: xxx
lark_doc_token: xxx
lark_doc_url: https://...
lark_sync_mode: overwrite
lark_sync_status: synced
lark_synced_at: YYYY-MM-DD HH:mm:ss CST
lark_content_hash: xxx
```

## 安全边界

- 不做全库自动同步，只同步当前文件。
- OB 是源文件，飞书是发布副本。
- 私人日记、账号密码、密钥、薪酬、隐私内容不要发布。
- Dataview 动态查询会转成静态提醒，不会在飞书里动态运行。
- 每位同事必须用自己的飞书账号授权 `lark-cli`。

## 维护者发版

```bash
./publish.sh 0.1.0
```

tag 名必须等于 `manifest.json` 的 version。BRAT 根据 GitHub Release 自动更新。
