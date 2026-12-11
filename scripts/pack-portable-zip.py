"""把 dist/web-portable 打成发布 zip：顶层目录固定叫 MaxmaHere。

用户下载后看到的是 MaxmaHere\\MaxmaHere.bat，而不是构建内部名 web-portable；
点开压缩包时一眼能看出该解压哪一层。
"""
import os, sys, zipfile

src = os.path.join('dist', 'web-portable')
out = sys.argv[1] if len(sys.argv) > 1 else 'dist/MaxmaHere-Portable.zip'
root_name = 'MaxmaHere'
count = 0
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for root, dirs, files in os.walk(src):
        dirs.sort(); files.sort()
        for f in files:
            p = os.path.join(root, f)
            rel = os.path.relpath(p, src).replace(os.sep, '/')
            z.write(p, f'{root_name}/{rel}')
            count += 1
print(f'{out}: {count} entries, {os.path.getsize(out)/1048576:.1f} MB')
