# 跨设备机器事实（多设备协作补录 · 2026-10-26）

> 目的：换机器的会话缺一块本机背景（工位 memory 机器特定不同步）。本文件随仓库走，
> 只记**跨设备有用的事实**；单机细节留在各自 memory。当前 GitHub 远端为 Public（公开作品集与 Pages 服务），严禁落盘真实内网 IP 与凭证
> （内网主机实际地址见单机私有配置）。

## 网络拓扑（工位机视角实测 2026-10-26，已脱敏）

| 角色 | 地址 | 说明 |
|---|---|---|
| 工位机（zlx 身份） | 172.26.x.x（见本地单机配置） | 本仓库所在开发机 |
| 记忆中心 hub | 172.26.x.x:8008（主）/ 8008/<host>/mcp 分主机 | 跑在实验室主机上，**不在工位机**——hub 所在机关机时③层不可用 |
| 文件中心 SMB | \\172.26.x.x\AI-Center | 公开账号见本地单机配置；大文件资产走这里不走 git |
| GitHub | zhaoliuxin926-ux/tpms-explorer（当前为 **Public**，公开作品集与 Pages 服务） | 代码+交接层唯一真源 |

- **③层（记忆中心）仅工位机接入**（用户定案 2026-10-26：hub 为导师部署，工位接入，宿舍
  电脑不接）——宿舍侧同步只走①②层（GitHub）。宿舍侧项目的经验沉淀（如仿真管线调研）
  经 GitHub 提交入库，不走 hub/SMB（宿舍可能不在同一内网，SMB 亦不保证可达）。
- hub 曾出现 MCP "Session not found" 长期失效（2026-10-25~26）——需 hub 侧重启服务；
  失效期间按纪律静默跳过，汇报内容留痕 progress.md 事后补报。

## 凭证纪律（跨机器不变）

- 智谱 key：**只经环境变量**（TPMS_LLM_KEY/BASE_URL/REG_PROVIDER 三件套，漏第三个=
  openai 协议打 anthropic 端点全 FAIL）；key 权威来源=用户本人，任何文档不落盘。
- Gitea / Nextcloud / SMB 凭证：记忆中心有记录——`search_memory_semantic("<服务名> 凭证
  token 端点")`；确无记录才问用户。
- GitHub push：git credential（HTTPS+PAT）；推送超时用
  `git -c http.postBuffer=524288000 -c http.version=HTTP/1.1 push`。

## 宿舍机事实（2026-10-28 实测，宿舍 ZCode 会话）

- Node **26.3.1**（超出 22/25 已验证对；48 门全绿通过）；无 nvm/fnm，切版本需先装管理器。
- Git Bash 为 **ucrt64 构建**（D:\Program Files\Git，无 mingw64 目录）：credential.helper 编译默认指向不存在的 `mingw64/bin/git-credential-manager.exe`——**系统级 `manager` 实测可用**（凭证走 Windows 凭证管理器）；global 勿写带引号绝对路径（git 把整串当 helper 名：`'credential-D:/...' is not a git command`）。
- GitHub PAT：fine-grained（仅 tpms-explorer 仓库 Contents RW，90 天）；clone/push/fetch 全链通。
- **历史清洗后对齐（2026-11-01 force push 起，旧 clone 的强纪律）**：旧 clone **严禁 `git pull`**
  （会把旧历史 merge 回主线）。完整对齐序：①**未推送提交只做离线备份**——`git bundle create
  ../pre-align-$(date +%m%d).bundle main`（**禁止 push backup-\* 分支到远端**：旧提交携带待清洗
  历史，会把污染重新变成远端可达引用——2026-11-02 Codex 复核修正）；`stash` 只保未提交改动
  （两层分开备份）；②`git stash push -u`（未提交改动）；③`git fetch origin && git reset --hard
  origin/main`；④`git stash pop`（有冲突即弃：以远端为准，旧工作已在 bundle/stash）。最稳=重新 clone。
  新 clone 的 main 可能未配 upstream（`git pull` 报 no tracking information）——用
  `git branch --set-upstream-to=origin/main main` 或直接 `git fetch && git reset --hard origin/main`。
- 其余纪律同工位：绝对路径、Write/Edit 改源码、中文长消息 commit -F。

## 环境差异备忘

- Node：工位 25.2.1 / CI 22——跨版本断言只钉语义不钉错误码（spawnSync 行为差异在案）。
- Shell：Git Bash；沙箱 cd 常失效一律绝对路径；**改源码用 Write/Edit 工具**（bash 内嵌
  引号转义会损坏文件）；python-heredoc 多层转义不可靠，含反斜杠内容一律字面 Edit。
- `git commit` 长中文消息：Write 写 UTF-8 文件 + `commit -F`；**bash 显示乱码≠存储损坏**
  （判定用 `git cat-file | od -c` 或 GitHub API，严禁见乱码就 amend）。
- 大文件资产（STL/ODB/网格）：specimens/* 已被 .gitignore 挡住（README 例外）——
  新大资产一律走文件中心，git 只管代码与文档。
- **工位机 Node 25.2.1 三个坑（2026-12-20 实测）**：① `fs.cpSync` 递归复制到含中文的目标路径会生成乱码目录且不复制文件——复制用 `copyFileSync` 递归自写；② Playwright `waitForFunction(async () => …)` 的 Promise 不被等待即判真——等待逻辑放 Node 侧显式轮询；③ JS 块注释内不能出现 `E*/Es`（`*/` 提前闭合），用行注释。
- `docs_consistency_check` 的链接巡检扫仓库内全部 `.md`（含 gitignored 的 `working/`）——在 `working/` 留存带相对链接的 `.md` 副本会让该门假红，副本用非 `.md` 扩展名。

## 交接文档通道（本批定案）

`agent_memory/`（本目录）+ `plans/` 自 2026-10-26 起随仓库跟踪：交接上下文随 git 走，
任何设备 clone 即得完整开工指引（progress.md 开工指引=每次会话第一步）。
