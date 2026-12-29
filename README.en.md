# Notification Sounds

[简体中文](README.md) · English

Use distinct sounds for completion, approvals, questions, blocked goals and failures, with separate subagent controls.

DSH 0.4.0-rc.1 verified by source review, automated checks and isolated Web loading. Desktop testing on this version is pending.

Plugin Node.js range `^24.22.3 || >=26.13.1`

## Install and use

In DSH Desktop, open Plugins → Add plugin → Git repository and paste this URL. Quit and reopen DSH after installation.

```text
https://github.com/iBobby-DSH-Plugins/dsh-sound.git
```

Choose and preview a completion sound in Plugins → My plugins → Notification Sounds → Settings. Master volume affects both channels and previews. The panel reports save failures. Replacing an upload removes the old audio only after the new selection is saved and no other setting uses it.

![Sound channels, events and volume](https://raw.githubusercontent.com/iBobby-DSH-Plugins/dsh-sound/main/docs/images/channels.webp)

Custom audio and settings stay in the current browser. Export and import them to move devices. If playback fails, try a preview and check autoplay permissions.

[Events and storage](https://github.com/iBobby-DSH-Plugins/dsh-sound/blob/main/docs/events-and-storage.md)

## Sources and licensing

[AI-Galaxy-GPU/dsh-sound](https://github.com/AI-Galaxy-GPU/dsh-sound) · Code uses [MIT](LICENSE). Third-party recordings are excluded. See [audio credits](https://github.com/iBobby-DSH-Plugins/dsh-sound/blob/main/NOTICE.md). © miHoYo. All rights reserved. Unofficial project.
