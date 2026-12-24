import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { computeScaledBounds, createWindowResizeSync } from "../electron/window-sync.cjs";

class FakeWindow extends EventEmitter {
  constructor(bounds, minimum = [100, 100]) {
    super();
    this.bounds = { ...bounds };
    this.minimum = minimum;
    this.maximized = false;
    this.minimized = false;
    this.visible = true;
    this.setCalls = [];
    this.destroyed = false;
  }

  getBounds() { return { ...this.bounds }; }
  getMinimumSize() { return this.minimum; }
  getMaximumSize() { return [0, 0]; }
  isDestroyed() { return this.destroyed; }
  isMaximized() { return this.maximized; }
  isMinimized() { return this.minimized; }
  isFullScreen() { return false; }
  isVisible() { return this.visible; }

  setBounds(next) {
    this.bounds = { ...next };
    this.setCalls.push({ ...next });
    this.emit("resize");
  }

  userResize(next) {
    this.bounds = { ...this.bounds, ...next };
    this.emit("resize");
  }

  close() {
    this.destroyed = true;
    this.emit("closed");
  }
}

function harness() {
  let clock = 1000;
  const frames = new Map();
  let nextFrame = 1;
  const workArea = { x: 0, y: 0, width: 2560, height: 1400 };
  const sync = createWindowResizeSync({
    screen: { getDisplayMatching: () => ({ workArea }) },
    now: () => clock,
    requestFrame: (callback) => {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (id) => frames.delete(id),
    idleMs: 180,
    graceMs: 120,
  });
  return {
    sync,
    advance(ms) { clock += ms; },
    flushFrames() {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
  };
}

test("按比例计算目标尺寸并受最小尺寸与工作区约束", () => {
  const next = computeScaledBounds(
    { x: 1900, y: 900, width: 800, height: 500 },
    1.5,
    1.5,
    { minWidth: 400, minHeight: 300, workArea: { x: 0, y: 0, width: 2560, height: 1400 } },
  );
  assert.deepEqual(next, { x: 1360, y: 650, width: 1200, height: 750 });
});

test("任一窗口拖动尺寸时其余窗口按帧跟随，程序回写不触发二次联动", () => {
  const h = harness();
  const main = new FakeWindow({ x: 0, y: 0, width: 1440, height: 960 }, [900, 640]);
  const pop1 = new FakeWindow({ x: 100, y: 80, width: 800, height: 600 }, [400, 300]);
  const pop2 = new FakeWindow({ x: 900, y: 80, width: 800, height: 600 }, [400, 300]);
  for (const win of [main, pop1, pop2]) h.sync.track(win);

  main.userResize({ width: 1584, height: 1056 });
  h.sync.track(pop1);
  h.advance(20);
  main.userResize({ width: 1728, height: 1152 });
  assert.equal(pop1.setCalls.length, 0, "合帧前不连续重写目标窗口");
  h.flushFrames();

  assert.equal(pop1.setCalls.length, 1);
  assert.deepEqual(pop1.getBounds(), { x: 100, y: 80, width: 960, height: 720 });
  assert.deepEqual(pop2.getBounds(), { x: 900, y: 80, width: 960, height: 720 });
  assert.equal(main.getBounds().width, 1728, "源窗口不被联动逻辑改写");

  h.advance(200);
  h.sync.finishGesture();
  assert.equal(main.setCalls.length, 0, "目标窗口的程序化 resize 不会反向缩放主窗口");
  assert.equal(pop1.setCalls.length, 1);

  pop1.userResize({ width: 1200, height: 900 });
  h.flushFrames();
  assert.equal(pop1.setCalls.length, 1, "用户手动调整的目标自身不被自己覆盖");
  assert.equal(main.getBounds().width, Math.round(1728 * (1200 / 960)));
  h.sync.finishGesture();
  main.close();
});

test("最小化/最大化/隐藏窗口不参与联动，最后一个窗口拖动时不产生写入", () => {
  const h = harness();
  const main = new FakeWindow({ x: 0, y: 0, width: 1200, height: 800 });
  const pop = new FakeWindow({ x: 50, y: 50, width: 800, height: 600 });
  h.sync.track(main);
  h.sync.track(pop);

  main.userResize({ width: 1260, height: 840 });
  h.flushFrames();
  assert.equal(pop.setCalls.length, 1);

  pop.minimized = true;
  main.userResize({ width: 1320, height: 880 });
  h.flushFrames();
  assert.equal(pop.setCalls.length, 1, "最小化窗口保持原尺寸");

  main.close();
  pop.close();
});
