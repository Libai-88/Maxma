import { createHash, randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { strFromU8, unzipSync } from "fflate";

export const officeFileVersion = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface OfficeFileSnapshot {
  bytes: Uint8Array;
  version: string;
  mode: number;
}

export interface OfficeFileReceipt {
  path: string;
  version: string;
  previousVersion: string | null;
  backupPath: string | null;
  changed: boolean;
  verified: true;
}

export function snapshotOfficeFile(file: string): OfficeFileSnapshot | null {
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile()) throw new Error("只能写入工作区内的普通文件。");
  const bytes = readFileSync(file);
  return { bytes, version: officeFileVersion(bytes), mode: stat.mode };
}

function verifyOfficePackage(file: string, bytes: Uint8Array): void {
  const extension = extname(file).toLowerCase();
  if (![".docx", ".xlsx", ".pptx"].includes(extension)) return;
  const parts = unzipSync(bytes, { filter: ({ name }) => /^(word\/document\.xml|xl\/worksheets\/[^/]+\.xml|ppt\/slides\/slide\d+\.xml)$/.test(name) });
  const entries = Object.entries(parts);
  const expected = extension === ".docx" ? /<w:document\b/ : extension === ".xlsx" ? /<worksheet\b/ : /<p:sld\b/;
  if (!entries.length || entries.some(([, part]) => !expected.test(strFromU8(part)))) {
    throw new Error("候选文件未通过 Office 结构回读校验。");
  }
}

function removeTemporary(file: string) {
  try { unlinkSync(file); } catch { /* A renamed file has no staging entry. */ }
}

export function commitOfficeFile(file: string, expectedVersion: string | null, data: Uint8Array, signal?: AbortSignal): OfficeFileReceipt {
  signal?.throwIfAborted();
  const previous = snapshotOfficeFile(file);
  const version = officeFileVersion(data);
  if (previous?.version === version) {
    verifyOfficePackage(file, previous.bytes);
    return { path: file, previousVersion: version, version, backupPath: null, changed: false, verified: true };
  }
  const previousVersion = previous?.version ?? null;
  if (previousVersion !== expectedVersion) throw new Error("文件已在外部修改，请重新打开后再操作。");
  const nonce = randomUUID();
  const temporary = file + ".maxma-" + nonce + ".tmp";
  const extension = extname(file);
  const backupPath = previous ? file.slice(0, file.length - extension.length) + ".maxma-backup-" + nonce + extension : null;
  let backupWritten = false;
  let published = false;
  try {
    writeFileSync(temporary, data, { flag: "wx", mode: previous?.mode });
    const staged = readFileSync(temporary);
    if (officeFileVersion(staged) !== version) throw new Error("候选文件写入后校验失败。");
    verifyOfficePackage(file, staged);
    if (backupPath && previous) {
      writeFileSync(backupPath, previous.bytes, { flag: "wx", mode: previous.mode });
      backupWritten = true;
      if (officeFileVersion(readFileSync(backupPath)) !== previous.version) throw new Error("恢复副本校验失败。");
    }
    signal?.throwIfAborted();
    if ((snapshotOfficeFile(file)?.version ?? null) !== expectedVersion) throw new Error("文件已在外部修改，请重新打开后再操作。");
    // A hard link publishes a complete new file without replacing an independently created target.
    if (previous) renameSync(temporary, file);
    else linkSync(temporary, file);
    published = true;
    if (snapshotOfficeFile(file)?.version !== version) throw new Error("写入后文件版本已变化，请重新检查" + (backupPath ? "。原版本：" + backupPath : "。"));
    return { path: file, previousVersion, version, backupPath, changed: true, verified: true };
  } finally {
    removeTemporary(temporary);
    if (backupPath && backupWritten && !published) removeTemporary(backupPath);
  }
}

export function restoreOfficeFile(receipt: OfficeFileReceipt): OfficeFileReceipt {
  const backup = receipt.backupPath && snapshotOfficeFile(receipt.backupPath);
  if (!backup || backup.version !== receipt.previousVersion) throw new Error("恢复副本缺失或已变更。");
  return commitOfficeFile(receipt.path, receipt.version, backup.bytes);
}
