# 事件提示音

简体中文 · [English](https://github.com/iBobby-DSH-Plugins/dsh-sound/blob/main/README.en.md)

为完成、审批、提问、阻塞和失败设置不同的声音，主会话与子代理可分别调节。

已验证 DSH 0.4.0-rc.1 的源码、自动化检查及隔离 Web 加载，尚未在该版 Desktop 实测。

插件声明的 Node.js 版本范围 `^24.22.3 || >=26.13.1`

## 安装与使用

在 DSH Desktop 的「插件 → 添加插件 → Git 仓库」中粘贴以下地址，安装后完全退出并重新打开 DSH。

```text
https://github.com/iBobby-DSH-Plugins/dsh-sound.git
```

在「插件 → 我的 → 事件提示音 → 设置」为任务完成选择声音，试听并调整音量。总音量同时影响两个通道和试听。保存失败时面板会提示。更换本地音频时，新配置保存成功后才会移除不再使用的旧音频。

![提示音通道、事件与音量](https://raw.githubusercontent.com/iBobby-DSH-Plugins/dsh-sound/main/docs/images/channels.webp)

自定义音频和设置保存在当前浏览器，换设备时可以导出再导入。听不到声音时先点击试听，检查自动播放权限。

[事件与存储](https://github.com/iBobby-DSH-Plugins/dsh-sound/blob/main/docs/events-and-storage.md)

## 来源与许可

[AI-Galaxy-GPU/dsh-sound](https://github.com/AI-Galaxy-GPU/dsh-sound) · 代码采用 [MIT](LICENSE)。第三方录音不在许可范围内，详见[音频署名](https://github.com/iBobby-DSH-Plugins/dsh-sound/blob/main/NOTICE.md)。© 米哈游版权所有。非官方项目。
