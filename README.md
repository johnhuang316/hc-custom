# hc-custom (Herdr Suite)

Windows 版 herdr-app 的客製套件。它把 agent panel、Spaces、Changes、Files 樹、tab 管理、panel 導覽、terminal Vim 選取模式與 FiraCode 字型集中在同一個套件裡。

需求：herdr-app 0.1.18 以上、herdr-core (`hc`)、Python 3（角色資料與對話歷史）、Git for Windows 內附的 Vim（terminal-visual）。

## 安裝

1. 確認 herdr-app 已安裝並且 Herdr 正在執行。
2. 取得套件並執行安裝器：

    ```powershell
    git clone https://github.com/poliyka-cqi/hc-custom.git
    cd hc-custom
    Set-ExecutionPolicy -Scope Process Bypass
    .\install.ps1            # 可加 -SkipFonts、-SkipIcons、-SkipLayout
    ```

之後要更新，在 repo 裡 `git pull` 再執行一次 `.\install.ps1`。

安裝器會先備份目前的 keys.json、settings.json 和 manager-workspace.json，再複製模組與資產。它只合併套件提供的按鍵和字型設定，不會覆蓋其他個人設定。

完成後重新載入 layout。

    herdr-app do layout.switch --name manager-workspace

## 模組

- manager-view 顯示 agent 狀態、角色、模型和 effort，支援搜尋、gg、G、j/k。
- agent-hover-card 是 manager-view 的 hover 卡片：固定寬度、自動換行，依狀態上色，顯示模型、effort、資料夾與位址。
- navigable-spaces、navigable-changes、transfer-files 提供 Vim 導覽和搜尋。
- transfer-files 使用 Cursor 的 Material Icon Theme 5.40.0 圖示對應。
- herdr-name-tabs 顯示 Herdr 名稱並支援重新命名。
- pane-direction 實作 Ctrl+W 後的 pane 導覽與分割。
- tab-sort 用 j/k 選取，Shift+j/k 排序，並可重新命名和複製名稱。
- terminal-visual 用 Vim 進入 terminal 選取模式，支援一般 terminal、Codex、Claude Code 和 agy 的歷史。

## 快捷鍵

- Ctrl+Shift+M 開啟 agent manager。
- Ctrl+Shift+U 開啟 Tab Sort。
- Ctrl+W 再按 h/j/k/l 切換 panel 或 pane。
- Ctrl+Shift+V 在 terminal 開啟 Vim 選取模式。
- terminal 選取模式使用原生 Vim 動作、Ctrl+F、Ctrl+B、yy 和 Esc。

## 套件內容

mods/、config/、fonts/ 和必要的 Material icons 會被安裝。Herdr 自動產生的 .d.ts、jsconfig.json、view.json、shared.json、window state 和 telemetry 不在套件內。

## 分享前檢查

請不要把個人的 view.json、shared.json、window.json、terminal session、SSH 設定或 role/session records 一起分享。manager-view 和 terminal-visual 會在使用者自己的機器上讀取這些資料。
