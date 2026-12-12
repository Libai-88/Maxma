"""把 dist/web-portable 打成发布 zip：顶层目录固定叫 MaxmaHere。

用户下载后看到的是 MaxmaHere\\MaxmaHere.bat，而不是构建内部名 web-portable；
点开压缩包时一眼能看出该解压哪一层。

输出名默认带版本号（来自 version.py）：dist/MaxmaHere-v<版本>-Portable.zip。
命令行显式传输出路径时仍尊重，但名字里必须带版本号，避免发布包互相覆盖、无法追溯。
"""
import glob
import hashlib
import os
import re
import sys
import zipfile

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(REPO_ROOT, "dist")
ROOT_NAME = "MaxmaHere"


def read_version():
    version_py = os.path.join(REPO_ROOT, "version.py")
    with open(version_py, "r", encoding="utf-8") as handle:
        match = re.search(r'__version__\s*=\s*["\']([^"\']+)["\']', handle.read())
    if not match:
        raise SystemExit(f"无法从 {version_py} 读取 __version__")
    raw = match.group(1).strip()
    version = raw[1:] if raw[:1].lower() == "v" else raw
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?", version):
        raise SystemExit(f"__version__ 格式异常：{raw}")
    return version


def resolve_output(version, argv):
    out = argv[0] if argv else os.path.join(DIST_DIR, f"{ROOT_NAME}-v{version}-Portable.zip")
    name = os.path.basename(out)
    if version not in name and f"v{version}" not in name:
        raise SystemExit(f"输出文件名必须包含版本号 {version}：{out}")
    return out


def clean_old_archives(out):
    """清掉上一版 zip 及校验文件；本次目标（及其 sidecar）留着由写入覆盖。"""
    pattern = os.path.join(DIST_DIR, f"{ROOT_NAME}-v*-Portable.zip")
    keep = {os.path.normcase(os.path.abspath(p)) for p in (out, out + ".sha256")}
    archives = glob.glob(pattern)
    for old in archives + [p + ".sha256" for p in archives]:
        if not os.path.isfile(old) or os.path.normcase(os.path.abspath(old)) in keep:
            continue
        os.remove(old)
        print(f"removed stale archive: {old}")


def write_checksum(out):
    digest = hashlib.sha256()
    with open(out, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    checksum_path = out + ".sha256"
    # 与 build-desktop-portable.ps1 同一口径：' *' 表示二进制模式，LF 行尾，
    # 不用 BOM（ascii），否则 coreutils 风格的校验会算错摘要或污染文件名。
    with open(checksum_path, "w", encoding="ascii", newline="\n") as handle:
        handle.write(f"{digest.hexdigest()} *{os.path.basename(out)}\n")
    return checksum_path


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    version = read_version()
    out = resolve_output(version, argv)
    parent = os.path.dirname(out)
    if parent:
        os.makedirs(parent, exist_ok=True)
    clean_old_archives(out)

    src = os.path.join(DIST_DIR, "web-portable")
    count = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for root, dirs, files in os.walk(src):
            dirs.sort(); files.sort()
            for f in files:
                p = os.path.join(root, f)
                rel = os.path.relpath(p, src).replace(os.sep, "/")
                z.write(p, f"{ROOT_NAME}/{rel}")
                count += 1

    checksum_path = write_checksum(out)
    print(f"{out}: {count} entries, {os.path.getsize(out)/1048576:.1f} MB")
    print(f"{checksum_path}: SHA-256 sidecar written")


if __name__ == "__main__":
    main()
