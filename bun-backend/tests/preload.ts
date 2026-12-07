/**
 * tests/preload.ts — `bun test` 的进程级前置（见 bunfig.toml 的 `[test] preload`）。
 *
 * 只做一件事：把三条内置渠道的 3s 启动注入关掉。
 *
 * 背景：`startBackgroundSync` / `startKiloBackgroundSync` / `startMagpieBootstrap`
 * 都是 `setTimeout(..., 3000)` + `unref()`。`unref()` 只保证不吊住进程退出，
 * **不阻止定时器触发**；而 `bun test` 在同一进程跑完全部文件，定时器会在某个
 * 后续文件执行时才 fire。那时 `MAXMA_DATA_DIR` 已被前一个文件的 afterEach 还原，
 * 于是它去探测开发机真实运行的服务（如 magpie 127.0.0.1:3425），把真实模型
 * 写进 providers.yaml —— 直接污染 tests/magpie.test.ts 的
 * 「不可达时保留现有列表」断言：单跑必过、全量必红。
 *
 * 这个开关只影响 `createApp()` 里的启动注入，不影响任何路由/服务本身的行为，
 * 测试仍然可以显式调用 `syncMagpieModels()` 等函数。
 */

process.env.MAXMA_TEST_NO_BOOTSTRAP = "1";
