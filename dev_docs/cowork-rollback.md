# Cowork 数据备份与回滚

`scripts\cowork-backup.ps1` 与 `scripts\cowork-rollback.ps1` 用于备份和恢复本地数据。代码版本切换是独立动作，默认不会随普通数据恢复一起发生。

## 1. 备份

```powershell
pwsh -NoProfile -File scripts\cowork-backup.ps1
```

默认备份 `api\data`，可选 `-DataDir` 指定其他数据目录。备份目录：

```text
api\data\backups\cowork-<label>-<timestamp>\
  manifest.json
  payload\
    maxma.db
    maxma.db-wal（存在时）
    maxma.db-shm（存在时）
    providers.yaml / mcp_servers.yaml / panel_configs.json / ...
    cowork\...
    config\personas\...
```

要点：

- `maxma.db` 与 WAL/SHM 一起拷贝，避免只拷主库丢失未落盘页。
- `manifest.json` 记录每个文件的字节数、SHA-256 与当前 git branch/head，不记录 secret 内容。
- Cowork staging 产物与数据库一起备份，恢复后任务记录与产物文件保持配套。
- 备份目录已被 `.gitignore` 忽略，不提交。
- 运行中备份可能拿到不一致快照；迁移或大改前先关闭应用，或加 `-StopApp`。

## 2. 恢复数据

只恢复数据、不切换代码：

```powershell
pwsh -NoProfile -File scripts\cowork-rollback.ps1 `
  -BackupPath api\data\backups\cowork-before-upgrade-20261215-120000 `
  -NoGit
```

不传 `-BackupPath` 时，脚本选择 `backups\cowork-*` 中最近一份包含数据库的备份。

恢复行为：

1. 检查工作区是否干净；有未提交改动默认拒绝，`-Force` 可强制。
2. 先在 `backups\rollback-<timestamp>\` 保存当前数据库快照。
3. 停止当前工作区或便携包内的 Maxma/Bun/Electron 进程。
4. 删除当前 WAL/SHM 后恢复 `maxma.db`，再复制备份中的 WAL/SHM。
5. 默认恢复配置文件和 `config\personas\`；`-NoConfig` 可跳过。
6. 恢复 `api\data\cowork\` 产物目录。
7. 输出 `backups\rollback-<timestamp>.json` 报告。

## 3. 切换代码版本

不带 `-NoGit` 时，脚本会执行 `git switch --detach <Ref>`。`-Ref` 默认是 `baseline-local-workbench-v2.7.0`；需要切换到其他提交或标签时显式传入：

```powershell
pwsh -NoProfile -File scripts\cowork-rollback.ps1 `
  -BackupPath api\data\backups\cowork-before-upgrade-20261215-120000 `
  -Ref <tag-or-commit>
```

当前数据库 schema 由 `bun-backend/src/db/core.ts` 的 `SCHEMA_VERSION` 管理，迁移只追加。用旧代码打开新数据库前先确认兼容性；只恢复数据时使用 `-NoGit`。

可选重建与验证：

```powershell
# 恢复后重建 Web 便携包并冒烟
pwsh -NoProfile -File scripts\cowork-rollback.ps1 -BackupPath <backup> -NoGit -Build -Smoke

# 重建桌面便携包
pwsh -NoProfile -File scripts\cowork-rollback.ps1 -BackupPath <backup> -NoGit -BuildDesktop
```

`-Build` 重建 `dist\web-portable\`，`-BuildDesktop` 重建桌面便携包，`-Smoke` 运行 `build\portable-smoke-test.ps1`。

## 4. 边界

- 脚本只处理本机数据目录与代码检出，不处理云端数据、自动更新或代码签名。
- 回滚不替代 Git 历史管理；需要保留的提交应先提交或创建分支。
- `api\data`、`config\personas` 等运行数据不得提交到仓库。
