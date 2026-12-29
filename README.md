# Relay

One board for every Claude Code session on this PC: see what each one does, answer it, start new ones. It runs on this PC only (`127.0.0.1`).

The version number is in `package.json`.

## Needs

Windows 10 or 11, Python 3.10 to 3.13, Node.js 24 or newer.

The window is one shared program (Electron) that all the apps use. It is too big for GitHub, so it is not in here. The easiest way to get it is the `overarch-suite` repository, whose `setup.py` fetches it. With this repository alone: put it in a folder next to the `overarch` repository, then unpack `electron-v45.7.0-win32-x64.zip` from Electron's releases page into `overarch/shell/runtime` and copy `overarch/shell/program` to `overarch/shell/runtime/resources/app`.

## Start

```
npm start
npm run code
pythonw ControlHub.pyw
```

No npm packages are needed. The sign-in secret, devices and logs are made in `data/` on first start and never belong in a repository.

`kit/` holds the parts that all apps share: look, icons, window. Some tests expect the other apps beside it.

## Good to know

Personal data, settings, backups and built programs are left out on purpose. Parts made by others are named in `THIRD-PARTY-NOTICES.md`.
