/* Bench preload：只加载真实桌面 preload，让页面在有 window.maxmaDesktop 的环境里跑起来。 */
const path = require("node:path");

require(path.resolve(__dirname, "..", "..", "desktop", "electron", "preload.cjs"));
