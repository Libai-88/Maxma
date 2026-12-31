import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const requireFromBackend = createRequire(new URL('../bun-backend/package.json', import.meta.url));
const sharp = requireFromBackend('sharp');
const master = await readFile(new URL('../build/templates/maxma-icon.svg', import.meta.url));
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const images = await Promise.all(sizes.map(async (size) => ({
  size,
  png: await sharp(master, { density: 288 }).resize(size, size).png().toBuffer(),
})));

// ICO stores a size directory followed by one image payload per size.
const directory = Buffer.alloc(6 + images.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(images.length, 4);
let offset = directory.length;
for (const [index, { size, png }] of images.entries()) {
  const entry = 6 + index * 16;
  directory[entry] = size % 256;
  directory[entry + 1] = size % 256;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += png.length;
}

const launcherIcon = new URL('../build/templates/MaxmaHere.ico', import.meta.url);
await writeFile(launcherIcon, Buffer.concat([directory, ...images.map(({ png }) => png)]));
await Promise.all([
  copyFile(launcherIcon, new URL('../desktop/build/MaxmaHere.ico', import.meta.url)),
  writeFile(new URL('../build/templates/MaxmaHere.png', import.meta.url), images.find(({ size }) => size === 256).png),
  writeFile(new URL('../web/public/images/brand/favicon.png', import.meta.url), images.find(({ size }) => size === 64).png),
]);
