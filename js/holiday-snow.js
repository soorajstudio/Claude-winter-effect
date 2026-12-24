(function () {
  "use strict";

  const bgCanvas = document.querySelector("canvas.cursor-grab");
  const dockCanvas = document.querySelector('canvas[dir="ltr"]');
  const dockEl = document.getElementById("dock");
  const toggleBtn = document.querySelector(
    'button[aria-label="Turn snow on"], button[aria-label="Turn snow off"]'
  );
  const auroraBtn = document.getElementById("btn-aurora");
  const snowplowBtn = document.getElementById("btn-snowplow");
  const treeBtn = document.getElementById("btn-tree");
  const ghostBtn = document.querySelector('[data-action="incognito"]');

  if (!bgCanvas || !dockCanvas) return;

  const bgCtx = bgCanvas.getContext("2d");
  const dockCtx = dockCanvas.getContext("2d");
  if (!bgCtx || !dockCtx) return;

  bgCanvas.style.zIndex = "4";

  // Winter mode starts OFF on page load; turns on when the winter button is clicked
  let snowEnabled = false;
  let auroraEnabled = false;
  let auroraAlpha = 0;
  let snowAlpha = 0; // fades falling snow in and out
  const motionQuery = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  let reduceMotion = !!(motionQuery && motionQuery.matches);
  let lastTime = performance.now();
  let targetWind = 0;
  let wind = 0;
  let cursorX = null;
  let cursorY = null;

  window.addEventListener(
    "mousemove",
    (e) => {
      const nx = e.clientX / Math.max(1, window.innerWidth);
      targetWind = (nx - 0.5) * 16;
      const rect = bgCanvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        cursorX = ((e.clientX - rect.left) / rect.width) * bgW;
        cursorY = ((e.clientY - rect.top) / rect.height) * bgH;
      }
    },
    { passive: true }
  );

  // Falling snowflakes
  const flakes = [];
  function flakeCountFor(w, h) {
    const count = Math.min(260, Math.max(130, Math.floor((w * h) / 6500)));
    return reduceMotion ? Math.round(count * 0.4) : count;
  }

  // Match the number of flakes to the canvas size, keeping existing ones in place
  function syncFlakes(w, h) {
    const count = flakeCountFor(w, h);
    if (flakes.length > count) flakes.length = count;
    for (const f of flakes) {
      if (f.x > w) f.x = Math.random() * w;
    }
    while (flakes.length < count) {
      // depth 0 = far away (small, soft, slow), 1 = close (large, crisp, fast); most are far
      const depth = Math.pow(Math.random(), 1.6);
      flakes.push({
        x: Math.random() * w,
        y: Math.random() * h,
        depth,
        r: 0.8 + depth * 2.2 + Math.random() * 0.4,
        vy: 16 + depth * 40 + Math.random() * 8,
        vx: (-5 + Math.random() * 10) * (0.4 + depth * 0.6),
        phase: Math.random() * Math.PI * 2,
        freq: 0.6 + Math.random() * 1.1,
        amp: 4 + depth * 13,
        alpha: 0.28 + depth * 0.55 + Math.random() * 0.12
      });
    }
  }

  let bgW = 0,
    bgH = 0,
    dpr = 1;
  function resizeBg() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = bgCanvas.parentElement
      ? bgCanvas.parentElement.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    bgW = Math.max(300, rect.width || window.innerWidth);
    bgH = Math.max(300, rect.height || window.innerHeight);
    bgCanvas.width = Math.round(bgW * dpr);
    bgCanvas.height = Math.round(bgH * dpr);
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    initBottomHeightmap(bgW);
    syncFlakes(bgW, bgH);
  }

  // Snowbank heightmap on dockCanvas (starts at 0, builds up slowly when winter mode is ON)
  const STEP = 4;
  const MIN_ROLL_SNOW = 1.2;
  let dockW = 656,
    dockH = 168,
    dockCornerR = 18,
    dockFlatBottom = 146;
  let dockLeft = 0,
    dockTop = 0;
  // Visible chat box edges in canvas coordinates; the box is a solid obstacle
  let boxTop = 0,
    boxBottom = 0;
  let cols = 0;
  let heights = new Float32Array(0);
  // Bottom viewport heightmap on bgCanvas (piles up falling snow along the bottom of the screen)
  let bottomCols = 0;
  let bottomHeights = new Float32Array(0);
  let dockSnowMax = 0;
  let bottomSnowMax = 0;

  // Snow sparks & plow spray particles
  const sparks = [];
  function emitSparks(x, y, vxBase, vyBase, count, sizeScale) {
    const sScale = sizeScale || 1;
    for (let i = 0; i < count; i++) {
      if (sparks.length > 340) sparks.shift();
      sparks.push({
        x: x + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 6,
        vx: vxBase + (Math.random() - 0.5) * 130,
        vy: vyBase - 25 - Math.random() * 105,
        r: (1.0 + Math.random() * 2.0) * sScale,
        life: 0.4 + Math.random() * 0.45,
        maxLife: 0.85
      });
    }
  }

  const snowClods = [];
  // True when a point is on (or just above) the top of the chat box
  function isOverDockSurface(globalX, yHint) {
    return (
      cols > 0 &&
      globalX >= dockLeft &&
      globalX <= dockLeft + dockW &&
      (yHint === undefined || yHint <= boxTop + dockCornerR + 16)
    );
  }

  function pickFloor(globalX, yHint) {
    return isOverDockSurface(globalX, yHint)
      ? { arr: heights, len: cols, x: globalX - dockLeft, maxH: 72 }
      : { arr: bottomHeights, len: bottomCols, x: globalX, maxH: 135 };
  }

  function depositSnowAt(globalX, radiusPx, depthToAdd, targetY) {
    const f = pickFloor(globalX, targetY);
    const iMin = Math.max(0, Math.floor((f.x - radiusPx) / STEP));
    const iMax = Math.min(f.len - 1, Math.ceil((f.x + radiusPx) / STEP));
    for (let i = iMin; i <= iMax; i++) {
      const dist = Math.abs(i * STEP - f.x);
      if (dist >= radiusPx) continue;
      const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
      f.arr[i] = Math.min(f.maxH, f.arr[i] + depthToAdd * weight);
    }
  }

  // Deposit an exact amount of snow (area in px^2) so snow is neither created nor lost
  function depositSnowArea(globalX, radiusPx, area, targetY) {
    const f = pickFloor(globalX, targetY);
    let weightSum = 0;
    const iMin = Math.max(0, Math.floor((f.x - radiusPx) / STEP));
    const iMax = Math.min(f.len - 1, Math.ceil((f.x + radiusPx) / STEP));
    for (let i = iMin; i <= iMax; i++) {
      const dist = Math.abs(i * STEP - f.x);
      if (dist < radiusPx) weightSum += Math.cos((dist / radiusPx) * Math.PI * 0.5);
    }
    if (weightSum > 0) {
      depositSnowAt(globalX, radiusPx, area / (STEP * weightSum), targetY);
    }
  }

  // Snowplow vehicle state (Phase 1: left-to-right across chat dock; Phase 2: right-to-left along bottom floor)
  // Reverses automatically when heavy snow or a hit snowman spills snow behind the vehicle
  const plow = {
    active: false,
    phase: "dock",
    x: 0,
    dir: 1,
    speed: 250,
    reversing: false,
    reverseUntilX: 0,
    reverseCount: 0,
    reverseCooldown: 0,
    sweepLeft: 0
  };

  function setButtonBusy(btn, busy) {
    if (!btn) return;
    btn.setAttribute("aria-disabled", String(busy));
    btn.style.opacity = busy ? "0.45" : "";
    btn.style.cursor = busy ? "default" : "";
  }

  function startSnowplow() {
    if (plow.active) return;
    plow.active = true;
    plow.phase = "dock";
    plow.dir = 1;
    plow.x = dockLeft - 60; // enters from the left edge so the blade clears the whole box
    plow.reversing = false;
    plow.reverseUntilX = 0;
    plow.reverseCount = 0;
    plow.reverseCooldown = 0;
    plow.sweepLeft = 0;
    setButtonBusy(snowplowBtn, true);
    wake();
  }

  // How many times the plow turns back before it pushes everything forward instead
  const MAX_REVERSALS = 6;
  const SPILL_DEPTH = 1.3; // snow thinner than this behind the plow just melts

  // Turn a ball into lumps that keep its shape for a moment and hold exactly its snow
  function crumbleBall(b, velocity) {
    const count = Math.max(12, Math.min(34, Math.round(b.r * 1.3)));
    const share = (Math.PI * b.r * b.r) / count;
    for (let k = 0; k < count; k++) {
      const angle = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * b.r * 0.9;
      const v = velocity(k / count);
      snowClods.push({
        x: b.x + Math.cos(angle) * d,
        y: b.y + Math.sin(angle) * d,
        vx: v.x,
        vy: v.y,
        r: 2 + Math.random() * b.r * 0.16,
        snowAmount: share,
        ignoreDock: plow.active && plow.phase === "bottom",
        debris: true,
        shade: Math.random() > 0.45 ? "#f2f1ed" : "#e3e4e8"
      });
    }
    removeBall(b);
  }

  // The blade knocks the bottom ball apart. The balls above lose their support and drop
  // over the moving vehicle, landing behind it
  function plowHitBalls(minX, maxX, groundY) {
    for (const b of [...balls]) {
      if (balls.indexOf(b) === -1 || b.tumble) continue;
      if (b.x < minX - b.r * 0.7 || b.x > maxX + b.r * 0.7) continue;
      const onDock = isOverDockSurface(b.x, b.y);
      if (onDock !== (plow.phase === "dock")) continue;
      // Skip anything flying above the vehicle
      if (b.y + b.r < getSnowSurfaceY(b.x, groundY) - 34) continue;

      const { chain } = getChainInfo(b);
      const back = !plow.reversing && plow.reverseCount < MAX_REVERSALS;
      const dir = plow.dir;
      emitSparks(chain[0].x, chain[0].y, dir * 90, -50, 10, 1.2);
      crumbleBall(chain[0], (t) =>
        back && t > 0.55
          ? { x: -dir * (30 + Math.random() * 90), y: -130 - Math.random() * 90 }
          : { x: dir * (190 + Math.random() * 130), y: -10 - Math.random() * 70 }
      );
      for (let k = 1; k < chain.length; k++) {
        const m = chain[k];
        detachBall(m);
        m.grabbed = false;
        m.tumble = true;
        m.vx = back
          ? -dir * (20 + k * 28 + Math.random() * 20)
          : dir * (330 + k * 30);
        m.vy = -70 - k * 35;
      }
    }
  }

  // Balls knocked off a snowman fall freely and crumble where they land
  function updateTumblingBall(b, dt) {
    const oldX = b.x;
    const oldY = b.y;
    b.vy += 640 * dt;
    b.x = Math.max(b.r, Math.min(bgW - b.r, b.x + b.vx * dt));
    b.y += b.vy * dt;
    b.rot = (b.rot || 0) + (b.vx * dt) / b.r;
    b.tumbleT = (b.tumbleT || 0) + dt;
    const onDock = resolveSupport(b, oldX, oldY);
    // (a ball wedged between the chat box and the screen edge crumbles there)
    if ((b.vy > 0 && b.y >= ballRestY(b.x, b.r, onDock)) || b.tumbleT > 2) {
      emitSparks(b.x, b.y + b.r * 0.6, 0, -30, 8);
      const vx = b.vx * 0.5;
      crumbleBall(b, () => ({
        x: vx + (Math.random() - 0.5) * 210,
        y: -20 - Math.random() * 100
      }));
    }
  }

  // Fresh heaps from a fallen snowman slump sideways instead of standing up as spikes
  function slumpHeaps(h, len, openEnds) {
    const maxHeap = 30;
    for (let pass = 0; pass < 14; pass++) {
      for (let i = 0; i < len; i++) {
        const over = h[i] - maxHeap;
        if (over <= 0) continue;
        const left = i > 0 || openEnds ? over * 0.35 : 0;
        const right = i < len - 1 || openEnds ? over * 0.35 : 0;
        h[i] -= left + right;
        if (i > 0) h[i - 1] += left;
        if (i < len - 1) h[i + 1] += right;
      }
    }
  }

  function plowDebrisInAir() {
    return snowClods.some((c) => c.debris) || balls.some((b) => b.tumble);
  }

  // Keep the pile at the blade a natural mound: anything too high or steep slides forward.
  // Returns the snow that was pushed past the end of the floor
  function shapePlowPile(h, len, start, step) {
    let carry = 0;
    let limit = 26;
    for (let i = start, n = 0; i >= 0 && i < len; i += step, n++) {
      const have = h[i] + carry;
      // Rises to a rounded crest, then holds level for as long as there is snow to spread
      limit = Math.min(38, 26 + n * 2.4);
      h[i] = Math.min(have, limit);
      carry = have - h[i];
      if (carry <= 0 && n > 7) break;
    }
    // Soften the front edge so the mound ends in a slope instead of a wall
    for (let i = start, n = 0; i + step >= 0 && i + step < len && n < 160; i += step, n++) {
      const over = h[i] - h[i + step] - 3;
      if (over > 0) {
        h[i] -= over / 2;
        h[i + step] += over / 2;
      }
    }
    return carry;
  }

  // Grainy texture pattern
  let grainPattern = null;
  function buildGrainPattern() {
    const gCan = document.createElement("canvas");
    gCan.width = 96;
    gCan.height = 96;
    const gCtx = gCan.getContext("2d");
    for (let i = 0; i < 400; i++) {
      const x = Math.random() * 96;
      const y = Math.random() * 96;
      const r = 0.45 + Math.random() * 0.85;
      const dark = Math.random() > 0.45;
      gCtx.fillStyle = dark
        ? `rgba(150, 155, 165, ${(0.05 + Math.random() * 0.08).toFixed(3)})`
        : `rgba(255, 255, 255, ${(0.12 + Math.random() * 0.14).toFixed(3)})`;
      gCtx.beginPath();
      gCtx.arc(x, y, r, 0, Math.PI * 2);
      gCtx.fill();
    }
    grainPattern = dockCtx.createPattern(gCan, "repeat");
  }

  function initBottomHeightmap(w) {
    const newCols = Math.ceil(w / STEP) + 1;
    const next = new Float32Array(newCols);
    if (bottomHeights.length > 0 && bottomCols > 1) {
      for (let i = 0; i < newCols; i++) {
        const oldIdx = Math.min(
          bottomHeights.length - 1,
          Math.round((i / Math.max(1, newCols - 1)) * (bottomHeights.length - 1))
        );
        next[i] = bottomHeights[oldIdx];
      }
    }
    bottomCols = newCols;
    bottomHeights = next;
  }

  function initHeightmap(w) {
    const newCols = Math.ceil(w / STEP) + 1;
    const next = new Float32Array(newCols);

    // Preserve existing snow proportionally on resize; starts at 0 on initial load
    if (heights.length > 0 && cols > 1) {
      for (let i = 0; i < newCols; i++) {
        const oldIdx = Math.min(
          heights.length - 1,
          Math.round((i / Math.max(1, newCols - 1)) * (heights.length - 1))
        );
        next[i] = heights[oldIdx];
      }
    }

    cols = newCols;
    heights = next;
  }

  function getDockCornerDrop(localX) {
    const d = Math.min(localX, dockW - localX);
    if (d >= dockCornerR || d < 0) return 0;
    const dx = dockCornerR - d;
    return dockCornerR - Math.sqrt(Math.max(0, dockCornerR * dockCornerR - dx * dx));
  }

  let greetingOffsetY = 0;

  // The visible chat box is the input's nearest rounded ancestor (the dock wrapper can be wider)
  function findChatBox() {
    const composer =
      dockEl.querySelector('[data-cds="ChatComposerDock"]') || dockEl;
    let el = document.querySelector('[data-testid="chat-input"]');
    while (el && el !== dockEl && el !== document.body) {
      if (parseFloat(getComputedStyle(el).borderTopLeftRadius) > 2) return el;
      el = el.parentElement;
    }
    return composer;
  }

  function centerGreeting(boxClientTop) {
    const greetingWrap = document.querySelector('[data-testid="greeting"]');
    if (!greetingWrap) return;
    // On narrow screens the greeting sits in a short clipped strip; let it show outside of it
    let clip = greetingWrap.parentElement;
    while (clip && clip.tagName !== "MAIN" && clip !== document.body) {
      if (getComputedStyle(clip).overflowY === "hidden") clip.style.overflow = "visible";
      clip = clip.parentElement;
    }
    const gwRect = greetingWrap.getBoundingClientRect();
    const naturalCenterY = (gwRect.top + gwRect.bottom) * 0.5 - greetingOffsetY;
    greetingOffsetY = Math.round(boxClientTop * 0.5 - naturalCenterY);
    greetingWrap.style.transform = "translateY(" + greetingOffsetY + "px)";
  }

  function positionDockCanvas() {
    if (!dockEl) return;
    const box = findChatBox();
    const boxRect = box.getBoundingClientRect();
    const bgRect = bgCanvas.getBoundingClientRect();

    const parsedR = parseFloat(getComputedStyle(box).borderTopLeftRadius);
    dockCornerR = Number.isFinite(parsedR) && parsedR > 2 ? Math.min(28, parsedR) : 18;

    centerGreeting(boxRect.top);

    dockW = Math.max(200, Math.round(boxRect.width || 656));
    dockH = 168;
    dockFlatBottom = dockH - Math.ceil(dockCornerR) - 2;

    dockLeft = boxRect.left - bgRect.left;
    boxTop = boxRect.top - bgRect.top;
    boxBottom = boxTop + Math.max(dockCornerR * 2, boxRect.height);
    dockTop = boxTop - dockFlatBottom;

    // Measure the canvas's own starting point: margins and scrollbar gutters differ by width
    dockCanvas.style.translate = "0px 0px";
    const originRect = dockCanvas.getBoundingClientRect();
    const relLeft = boxRect.left - originRect.left;
    const relTop = boxRect.top - originRect.top - dockFlatBottom;

    dockCanvas.style.width = dockW + "px";
    dockCanvas.style.height = dockH + "px";
    dockCanvas.style.translate =
      relLeft.toFixed(1) + "px " + relTop.toFixed(1) + "px";
    dockCanvas.style.zIndex = "3";

    const curDpr = Math.min(window.devicePixelRatio || 1, 2);
    dockCanvas.width = Math.round(dockW * curDpr);
    dockCanvas.height = Math.round(dockH * curDpr);
    dockCtx.setTransform(curDpr, 0, 0, curDpr, 0, 0);

    initHeightmap(dockW);
  }

  // Re-measure everything and carry snowballs, ghosts and the plow along with their floor
  function layout() {
    const old = { bgW, bgH, dockLeft, dockW, boxTop };
    const onDock = new Map();
    for (const b of balls) {
      onDock.set(b, isOverDockSurface(b.x, getChainInfo(b).chain[0].y));
    }

    resizeBg();
    positionDockCanvas();

    if (old.bgW > 0 && old.dockW > 0) {
      const mapX = (x, dock) =>
        dock
          ? dockLeft + ((x - old.dockLeft) / old.dockW) * dockW
          : (x / old.bgW) * bgW;
      for (const b of balls) {
        if (b.grabbed && !b.ghostHeld) continue;
        const dock = onDock.get(b);
        b.x = mapX(b.x, dock);
        b.y += dock ? boxTop - old.boxTop : bgH - old.bgH;
      }
      for (const job of new Set(ghosts.map((g) => g.job))) {
        job.targetX = mapX(job.targetX, !job.onBottom);
      }
      for (const g of ghosts) {
        g.rollGoalX = mapX(g.rollGoalX, !g.rollFloorBottom);
      }
      for (const t of trees) {
        if (t === grabbedTree) continue;
        t.x = mapX(t.x, t.onDock);
        // No room left below the chat box: move the tree on top of it
        if (!t.onDock && !isBottomRoomy()) {
          t.onDock = true;
          t.x = dockLeft + (t.x / bgW) * dockW;
        }
        if (t.onDock) t.x = Math.max(dockLeft + 34, Math.min(dockLeft + dockW - 34, t.x));
      }
      if (plow.active) plow.x = mapX(plow.x, plow.phase === "dock");
    }
    wake();
  }

  function getBottomSnowSurfaceY(globalX) {
    if (bottomCols === 0) return bgH;
    const clampedX = Math.max(0, Math.min(bgW, globalX));
    const fIdx = Math.max(0, Math.min(bottomCols - 1, clampedX / STEP));
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(bottomCols - 1, i0 + 1);
    const frac = fIdx - i0;
    const h = bottomHeights[i0] * (1 - frac) + bottomHeights[i1] * frac;
    return bgH - h;
  }

  // Snow tapers off toward the rounded ends; shared by drawing and physics so they always agree
  function dockEdgeTaper(localX) {
    const t = Math.min(1, Math.max(0, Math.min(localX, dockW - localX) / 12));
    return 0.2 + 0.8 * t * (2 - t);
  }

  function getDockSnowDepth(localX) {
    if (cols === 0) return 0;
    const fIdx = Math.max(0, Math.min(cols - 1, localX / STEP));
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(cols - 1, i0 + 1);
    const frac = fIdx - i0;
    return (heights[i0] * (1 - frac) + heights[i1] * frac) * dockEdgeTaper(localX);
  }

  function getSnowSurfaceY(globalX, yHint) {
    if (!isOverDockSurface(globalX, yHint)) {
      return getBottomSnowSurfaceY(globalX);
    }
    const localX = globalX - dockLeft;
    return boxTop + getDockCornerDrop(localX) - getDockSnowDepth(localX);
  }

  // Horizontal offset into a rounded top corner (negative = left corner, positive = right corner)
  function cornerOffset(x) {
    if (x < dockLeft + dockCornerR) return x - (dockLeft + dockCornerR);
    if (x > dockLeft + dockW - dockCornerR) return x - (dockLeft + dockW - dockCornerR);
    return 0;
  }

  // Ball centre height when resting on a floor
  function ballRestY(x, r, onDock) {
    if (!onDock) return getBottomSnowSurfaceY(x) - r;
    const reach = dockCornerR + r;
    const off = cornerOffset(x);
    const centerY = boxTop + dockCornerR - Math.sqrt(Math.max(0, reach * reach - off * off));
    return centerY - getDockSnowDepth(x - dockLeft);
  }

  // Push a ball out of the solid chat box, using its previous centre to choose the side
  function pushOutOfBox(b, oldX, oldY) {
    const left = dockLeft,
      right = dockLeft + dockW,
      c = dockCornerR,
      reach = c + b.r;
    const qx = Math.max(left + c, Math.min(right - c, b.x));
    const qy = Math.max(boxTop + c, Math.min(boxBottom - c, b.y));
    const dx = b.x - qx,
      dy = b.y - qy,
      d = Math.hypot(dx, dy);
    if (d >= reach) return;

    let nx = 0,
      ny = 0;
    if (b.x > left && b.x < right && b.y > boxTop && b.y < boxBottom) {
      if (oldX <= left) {
        nx = -1;
        b.x = left - b.r;
      } else if (oldX >= right) {
        nx = 1;
        b.x = right + b.r;
      } else if (oldY >= boxBottom) {
        ny = 1;
        b.y = boxBottom + b.r;
      } else {
        ny = -1;
        b.y = boxTop - b.r;
      }
    } else {
      nx = dx / d;
      ny = dy / d;
      b.x = qx + nx * reach;
      b.y = qy + ny * reach;
    }

    // Too big for the gap between the box and the screen edge: rest on top of the gap instead
    const wallX = Math.max(b.r + 4, Math.min(bgW - b.r - 4, b.x));
    if (wallX !== b.x) {
      b.x = wallX;
      const off = Math.min(reach, Math.abs(cornerOffset(wallX)));
      b.y = Math.min(b.y, boxTop + c - Math.sqrt(reach * reach - off * off));
      nx = 0;
      ny = -1;
    }

    const vn = b.vx * nx + b.vy * ny;
    if (vn < 0) {
      b.vx -= 1.3 * vn * nx;
      b.vy -= 1.3 * vn * ny;
    }
  }

  // Decide which floor a moving ball is on, resolving contact with the chat box
  function resolveSupport(b, oldX, oldY) {
    if (
      b.x >= dockLeft &&
      b.x <= dockLeft + dockW &&
      oldY <= boxTop + dockCornerR &&
      b.y <= boxBottom + b.r
    ) {
      return true;
    }
    pushOutOfBox(b, oldX, oldY);
    return false;
  }

  function consumeSnowAt(globalX, radiusPx, depthToTake, yHint) {
    const f = pickFloor(globalX, yHint);
    const iMin = Math.max(0, Math.floor((f.x - radiusPx) / STEP));
    const iMax = Math.min(f.len - 1, Math.ceil((f.x + radiusPx) / STEP));
    let totalTaken = 0;
    for (let i = iMin; i <= iMax; i++) {
      const dist = Math.abs(i * STEP - f.x);
      if (dist >= radiusPx) continue;
      const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
      const avail = Math.max(0, f.arr[i] - MIN_ROLL_SNOW);
      const take = Math.min(avail, depthToTake * weight);
      if (take > 0) {
        f.arr[i] -= take;
        totalTaken += take;
      }
    }
    return totalTaken;
  }

  function rollAndGrowBall(ball, distMoved, moveDir) {
    ball.rot = (ball.rot || 0) + (moveDir * distMoved) / ball.r;
    // Bank tiny movements so slow rolls gather the same snow at any frame rate
    distMoved += ball.rollCarry || 0;
    ball.rollCarry = 0;
    if (ball.r >= 34) return;
    if (distMoved < 0.4) {
      ball.rollCarry = distMoved;
      return;
    }

    const contactW = Math.max(10, ball.r * 0.85);
    const depth = distMoved * (ball.ghostHeld ? 0.26 : 0.16);
    const taken = consumeSnowAt(ball.x, contactW, depth, ball.y + ball.r);

    if (taken > 0.01) {
      const areaGain = taken * STEP * 0.85;
      const newArea = Math.PI * ball.r * ball.r + areaGain;
      ball.r = Math.min(34, Math.sqrt(newArea / Math.PI));

      if (Math.random() < 0.65) {
        emitSparks(
          ball.x - moveDir * ball.r * 0.3,
          getSnowSurfaceY(ball.x, ball.y + ball.r),
          -moveDir * (25 + Math.random() * 45),
          -10,
          Math.min(3, Math.max(1, Math.floor(distMoved / 6)))
        );
      }
    }
  }

  // Interactive Snowballs (unlimited) & Snowman Stacking
  let nextBallId = 1;
  const balls = [];

  function createBall(x, y, r) {
    const b = {
      id: nextBallId++,
      x,
      y,
      vx: 0,
      vy: 0,
      r: r || 13,
      grabbed: false,
      stackBelow: null,
      stackAbove: null,
      lookDir: Math.random() > 0.5 ? 0.35 : -0.35
    };
    balls.push(b);
    return b;
  }

  function getChainInfo(ball) {
    let bottom = ball;
    let guard = 0;
    while (bottom.stackBelow && guard++ < 10) {
      bottom = bottom.stackBelow;
    }
    const chain = [];
    let cur = bottom;
    guard = 0;
    while (cur && guard++ < 10) {
      chain.push(cur);
      cur = cur.stackAbove;
    }
    return {
      chain,
      index: chain.indexOf(ball),
      length: chain.length
    };
  }

  function detachBall(ball) {
    if (ball.stackBelow) {
      ball.stackBelow.stackAbove = null;
      ball.stackBelow = null;
    }
    if (ball.stackAbove) {
      ball.stackAbove.stackBelow = null;
      ball.stackAbove = null;
    }
  }

  // Single exit point for balls, so a held ball is never left grabbed after it is gone
  function removeBall(ball) {
    detachBall(ball);
    const idx = balls.indexOf(ball);
    if (idx !== -1) balls.splice(idx, 1);
    if (grabbedBall === ball) {
      grabbedBall = null;
      document.body.style.userSelect = "";
      setCursor("");
    }
    ball.grabbed = false;
    ball.ghostHeld = false;
  }

  function collapseChain(chain) {
    const centerX = chain[0].x;
    for (const b of chain) {
      const ballArea = Math.PI * b.r * b.r;
      const clodCount = Math.max(14, Math.min(38, Math.round(b.r * 1.3)));
      const snowPerClod = ballArea / clodCount;

      for (let k = 0; k < clodCount; k++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.random() * b.r * 0.85;
        snowClods.push({
          x: b.x + Math.cos(angle) * dist,
          y: b.y + Math.sin(angle) * dist,
          vx: (b.x - centerX) * 1.2 + (Math.random() - 0.5) * 95,
          vy: -20 - Math.random() * 75,
          r: 2.2 + Math.random() * 3.4,
          snowAmount: snowPerClod,
          shade: Math.random() > 0.45 ? "#f2f1ed" : "#e3e4e8"
        });
      }

      emitSparks(b.x, b.y, 0, -40, 8);
      removeBall(b);
    }
  }

  // Would this stack of balls (bottom to top) stay up?
  function stackHolds(chain) {
    if (chain.length >= 4) return false;
    for (let i = 0; i < chain.length - 1; i++) {
      const support = chain[i];
      if (chain[i + 1].r > support.r * 0.98) return false;
      let massAbove = 0;
      for (let j = i + 1; j < chain.length; j++) massAbove += chain[j].r * chain[j].r;
      if (massAbove > support.r * support.r * 1.38) return false;
    }
    return true;
  }

  function checkWeightStability() {
    const checked = new Set();
    for (const b of [...balls]) {
      if (checked.has(b) || !b.stackBelow) continue;
      const { chain } = getChainInfo(b);
      for (const m of chain) checked.add(m);
      if (!stackHolds(chain)) collapseChain(chain);
    }
  }

  function tryStackBall(ball) {
    if (ball.stackBelow) return false;
    for (const other of balls) {
      if (other === ball || other.grabbed || other.stackAbove || other.tumble) continue;
      const { chain } = getChainInfo(other);
      if (chain.includes(ball)) continue;
      // Only a ball the user drops can overload a snowman; any other settles only if it holds
      if (!ball.byHand && !stackHolds([...chain, ball])) continue;

      const dx = ball.x - other.x;
      const dy = ball.y - other.y;
      const dist = Math.hypot(dx, dy);
      const targetDist = other.r * 0.72 + ball.r * 0.72;

      if (
        Math.abs(dx) < other.r * 0.98 &&
        dy < other.r * 0.25 &&
        dist < other.r + ball.r + 12
      ) {
        ball.stackBelow = other;
        other.stackAbove = ball;
        ball.x = other.x;
        ball.y = other.y - targetDist;
        ball.vx = 0;
        ball.vy = 0;
        checkWeightStability();
        return true;
      }
    }
    return false;
  }

  // Pointer interaction (only active when winter mode is ON)
  let grabbedBall = null;
  let scrapingFloor = false;
  let scrapeGathered = 0;
  let lastPointerX = 0;
  let lastPointerY = 0;

  // Recent pointer positions; throw speed is measured over real time, so a paused hand means no throw
  let pointerTrail = [];
  function trackPointer(pos) {
    const now = performance.now();
    pointerTrail.push({ x: pos.x, y: pos.y, t: now });
    while (pointerTrail.length > 1 && now - pointerTrail[0].t > 100) pointerTrail.shift();
  }
  function getPointerVelocity() {
    const now = performance.now();
    const last = pointerTrail[pointerTrail.length - 1];
    const first = pointerTrail[0];
    if (!last || last === first || now - last.t > 80) return { vx: 0, vy: 0 };
    const span = Math.max(0.016, (last.t - first.t) / 1000);
    const vx = (last.x - first.x) / span;
    const vy = (last.y - first.y) / span;
    const k = Math.min(1, 600 / Math.max(1, Math.hypot(vx, vy)));
    return { vx: vx * k, vy: vy * k };
  }

  let currentCursor = "";
  function setCursor(value) {
    if (value === currentCursor) return;
    currentCursor = value;
    document.body.style.cursor = value;
  }

  // Leftover snow and snowballs stay playable after the snowfall is switched off
  function canInteract() {
    return snowEnabled || balls.length > 0 || trees.length > 0 || dockSnowMax > 1 || bottomSnowMax > 1;
  }

  const CONTROL_SELECTOR =
    'button, a, input, textarea, select, [role="button"], [contenteditable="true"]';

  function isInsideChatInput(target, pos) {
    if (!target || !target.closest) return false;
    if (
      target.closest(CONTROL_SELECTOR)
    ) {
      return true;
    }
    if (target.closest('[data-cds="ChatComposerDock"]')) {
      // Allow snow interaction on/above the top snowbank border; only block inside the input box itself
      return pos.y > dockTop + dockFlatBottom + 6;
    }
    return false;
  }

  function toCanvasCoords(e) {
    const rect = bgCanvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * bgW,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * bgH
    };
  }

  function findBallAt(x, y) {
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      if (Math.hypot(x - b.x, y - b.y) <= Math.max(24, b.r + 12)) {
        return b;
      }
    }
    return null;
  }

  window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !canInteract()) return;
    if (
      e.target &&
      e.target.closest &&
      e.target.closest(CONTROL_SELECTOR)
    ) {
      return;
    }

    const pos = toCanvasCoords(e);
    lastPointerX = pos.x;
    lastPointerY = pos.y;
    pointerTrail = [];
    trackPointer(pos);

    wake();

    // Always check snowballs FIRST so single-click selection works reliably even near the dock edge
    const hit = findBallAt(pos.x, pos.y);
    if (hit) {
      e.preventDefault();
      if (window.getSelection) window.getSelection().removeAllRanges();
      detachBall(hit);
      // Taking a ball out of a ghost's hands: the ghost lets go and looks for more snow
      if (hit.ghostHeld) {
        hit.ghostHeld = false;
        for (const g of ghosts) {
          if (g.activeBall === hit) {
            g.activeBall = null;
            g.phase = "wait_snow";
            g.t = 0;
          }
        }
      }
      hit.grabbed = true;
      hit.tumble = false;
      hit.tumbleT = 0;
      hit.vx = 0;
      hit.vy = 0;
      grabbedBall = hit;
      scrapingFloor = false;
      document.body.style.userSelect = "none";
      setCursor("grabbing");
      return;
    }

    const tree = findTreeAt(pos.x, pos.y);
    if (tree) {
      e.preventDefault();
      if (window.getSelection) window.getSelection().removeAllRanges();
      grabTree(tree, pos);
      document.body.style.userSelect = "none";
      setCursor("grabbing");
      return;
    }

    if (isInsideChatInput(e.target, pos)) return;
    if (
      pos.y > dockTop + dockFlatBottom + 8 &&
      pos.x >= dockLeft &&
      pos.x <= dockLeft + dockW &&
      pos.y < boxBottom
    ) {
      return;
    }

    if (
      (pos.x >= dockLeft &&
        pos.x <= dockLeft + dockW &&
        pos.y >= getSnowSurfaceY(pos.x, pos.y) - 28 &&
        pos.y <= dockTop + dockFlatBottom + 8) ||
      pos.y >= getBottomSnowSurfaceY(pos.x) - 28
    ) {
      e.preventDefault();
      if (window.getSelection) window.getSelection().removeAllRanges();
      scrapingFloor = true;
      scrapeGathered = 0;
      emitSparks(pos.x, getSnowSurfaceY(pos.x, pos.y), 0, -25, 4);
      document.body.style.userSelect = "none";
      setCursor("grabbing");
    }
  });

  window.addEventListener("pointermove", (e) => {
    const pos = toCanvasCoords(e);
    if (grabbedTree) {
      moveTree(pos);
      return;
    }
    if (!grabbedBall && !scrapingFloor) {
      const overControl =
        e.target && e.target.closest && e.target.closest(CONTROL_SELECTOR);
      setCursor(!overControl && (findBallAt(pos.x, pos.y) || findTreeAt(pos.x, pos.y)) ? "grab" : "");
      return;
    }
    const dx = pos.x - lastPointerX;
    const dy = pos.y - lastPointerY;
    lastPointerX = pos.x;
    lastPointerY = pos.y;

    if (scrapingFloor) {
      const dist = Math.hypot(dx, dy);
      const onDockFloor = isOverDockSurface(pos.x, pos.y);
      const onBottomFloor = pos.y >= getBottomSnowSurfaceY(pos.x) - 40;
      if (dist > 1 && (onDockFloor || onBottomFloor)) {
        scrapeGathered += consumeSnowAt(pos.x, 14, dist * 0.22, pos.y);
        emitSparks(
          pos.x,
          getSnowSurfaceY(pos.x, pos.y),
          -dx * 3,
          -15,
          Math.min(4, Math.max(1, Math.floor(dist / 5)))
        );
        // The new ball holds exactly the snow that was scraped together
        if (scrapeGathered >= 40) {
          const r = Math.sqrt((scrapeGathered * STEP) / Math.PI);
          const surfY = getSnowSurfaceY(pos.x, pos.y);
          const b = createBall(pos.x, surfY - r, r);
          b.grabbed = true;
          grabbedBall = b;
          scrapingFloor = false;
          scrapeGathered = 0;
          emitSparks(pos.x, surfY, 0, -35, 6);
        }
      }
      return;
    }

    trackPointer(pos);
    const ball = grabbedBall;
    const prevX = ball.x;
    const prevY = ball.y;
    ball.x = Math.max(ball.r + 4, Math.min(bgW - ball.r - 4, pos.x));
    ball.y = pos.y;

    const onDock = resolveSupport(ball, prevX, prevY);
    const restY = ballRestY(ball.x, ball.r, onDock);
    if (ball.y >= restY - 4) {
      const nearSurface = ball.y - restY < 40;
      ball.y = restY;
      if (nearSurface) {
        rollAndGrowBall(ball, Math.abs(ball.x - prevX), Math.sign(ball.x - prevX) || 1);
        // Re-clamp after radius growth so it stays strictly on top of the floor
        ball.y = ballRestY(ball.x, ball.r, onDock);
      }
    }

    // Immediate collision check while dragging so grabbed ball pushes or destroys others
    resolveBallCollisions();
  });

  function releaseGrabbed(e) {
    if (scrapingFloor && scrapeGathered > 0) {
      // Not enough for a ball: put the loose snow back
      depositSnowArea(lastPointerX, 14, scrapeGathered * STEP, lastPointerY);
      scrapeGathered = 0;
    }
    scrapingFloor = false;
    document.body.style.userSelect = "";
    if (grabbedTree) {
      dropTree();
      setCursor(e && e.type === "pointerup" ? "grab" : "");
      return;
    }
    if (!grabbedBall) {
      setCursor("");
      return;
    }
    const b = grabbedBall;
    const v = getPointerVelocity();
    grabbedBall = null;
    b.grabbed = false;
    b.byHand = true;
    b.vx = v.vx;
    b.vy = v.vy;
    tryStackBall(b);
    setCursor(e && e.type === "pointerup" ? "grab" : "");
  }

  window.addEventListener("pointerup", releaseGrabbed);
  window.addEventListener("pointercancel", releaseGrabbed);
  // A long press on a held item must not open the browser menu and cancel the drag
  window.addEventListener("contextmenu", (e) => {
    if (grabbedBall || grabbedTree || scrapingFloor) e.preventDefault();
  });
  // Keep touch drags from scrolling the page while something is held
  window.addEventListener(
    "touchmove",
    (e) => {
      if ((grabbedBall || grabbedTree || scrapingFloor) && e.cancelable) e.preventDefault();
    },
    { passive: false }
  );

  // The last thin traces behind the plow melt, so nothing is left lying on a cleared floor
  function meltThinSnowBehindPlow(dt) {
    const onDock = plow.phase === "dock";
    const h = onDock ? heights : bottomHeights;
    const len = onDock ? cols : bottomCols;
    const rear = Math.floor((plow.x - (onDock ? dockLeft : 0)) / STEP) - plow.dir * 10;
    const keep = Math.exp(-dt * 3);
    for (let i = rear; i >= 0 && i < len; i -= plow.dir) {
      if (h[i] <= SPILL_DEPTH) h[i] *= keep;
    }
  }

  function updatePlow(dt) {
    if (plow.sweepLeft > 0) {
      // Thin leftovers melt away smoothly behind the plow instead of vanishing
      plow.sweepLeft = Math.max(0, plow.sweepLeft - dt);
      const keep = Math.exp(-dt * 4);
      for (let i = 0; i < cols; i++) heights[i] *= keep;
      if (!plow.active) {
        for (let i = 0; i < bottomCols; i++) bottomHeights[i] *= keep;
      }
    }
    if (!plow.active) return;
    if (plow.reverseCooldown > 0) {
      plow.reverseCooldown = Math.max(0, plow.reverseCooldown - dt);
    }

    meltThinSnowBehindPlow(dt);
    slumpHeaps(heights, cols, false);
    slumpHeaps(bottomHeights, bottomCols, true); // snow may slide off the screen

    const moveDir = plow.reversing ? -plow.dir : plow.dir;
    const moveSpeed = plow.reversing ? plow.speed * 0.85 : plow.speed;
    plow.x += moveDir * moveSpeed * dt;
    const bladeX = plow.x + plow.dir * 44;

    if (plow.phase === "dock") {
      const groundY = dockTop + dockFlatBottom;

      // Bulldoze snow ahead of the blade (conserving snow into a growing pile in front + scattering some)
      if (!plow.reversing && bladeX >= dockLeft && bladeX <= dockLeft + dockW + 6) {
        const bladeIdx = Math.min(
          cols - 1,
          Math.max(0, Math.floor((bladeX - dockLeft) / STEP))
        );
        const startIdx = Math.max(0, bladeIdx - 3);
        let scooped = 0;
        for (let i = startIdx; i <= bladeIdx; i++) {
          if (heights[i] > 0.15) {
            scooped += heights[i];
            heights[i] = 0;
          }
        }
        if (scooped > 0.4) {
          // ~72% builds up into a snow wave directly in front of the blade
          const pushTotal = scooped * 0.72;
          let remaining = pushTotal;
          for (let offset = 2; offset <= 7; offset++) {
            const aheadIdx = bladeIdx + offset;
            if (aheadIdx < cols) {
              heights[aheadIdx] += pushTotal / 6;
              remaining -= pushTotal / 6;
            }
          }
          remaining += shapePlowPile(heights, cols, bladeIdx + 1, 1);
          // If at the right edge of the dock, the pushed snow spills off onto the bottom floor
          if (remaining > 0.5 && snowClods.length < 220) {
            snowClods.push({
              x: dockLeft + dockW + 2,
              y: groundY + 4,
              vx: 25 + Math.random() * 35,
              vy: 15 + Math.random() * 25,
              r: 2.2 + Math.random() * 2.2,
              snowAmount: remaining * STEP,
              ignoreDock: true,
              shade: "#f4f3ef"
            });
          }

          // ~18% scatters as sparks & small clods
          emitSparks(bladeX + 2, groundY - 6, 155, -75, 5, 1.25);
        }
      }

      plowHitBalls(
        plow.x - 36,
        bladeX,
        groundY
      );

      // Check if snow spilled behind the truck -> reverse to clean it up!
      if (
        !plow.reversing &&
        plow.reverseCooldown <= 0 &&
        plow.reverseCount < MAX_REVERSALS &&
        !plowDebrisInAir() &&
        plow.x > dockLeft + 55
      ) {
        const curIdx = Math.min(
          cols - 1,
          Math.max(0, Math.floor((plow.x - dockLeft) / STEP))
        );
        let spilledX = -1;
        for (let i = curIdx - 3; i >= 0; i--) {
          if (heights[i] > SPILL_DEPTH) {
            spilledX = dockLeft + i * STEP;
          }
        }
        if (spilledX !== -1) {
          plow.reversing = true;
          plow.reverseUntilX = Math.max(dockLeft - 60, spilledX - 58);
          plow.reverseCount++;
        }
      } else if (plow.reversing && plow.x <= plow.reverseUntilX) {
        plow.reversing = false;
        plow.reverseCooldown = 0.45;
      }

      // Wait just past the edge until everything knocked loose has landed
      if (plowDebrisInAir()) plow.x = Math.min(plow.x, dockLeft + dockW + 45);
      if (!plow.reversing && !plowDebrisInAir() && plow.x > dockLeft + dockW + 40) {
        // Push any remaining edge snow off the right side onto the bottom floor
        let edgeLeftover = 0;
        for (let i = Math.max(0, cols - 10); i < cols; i++) {
          edgeLeftover += heights[i];
          heights[i] = 0;
        }
        if (edgeLeftover > 1) {
          const n = Math.min(14, Math.max(3, Math.round(edgeLeftover / 8)));
          for (let k = 0; k < n; k++) {
            snowClods.push({
              x: dockLeft + dockW + 2,
              y: groundY + 4,
              vx: 25 + Math.random() * 45,
              vy: 10 + Math.random() * 25,
              r: 2.2 + Math.random() * 2.4,
              snowAmount: (edgeLeftover * STEP) / n,
              ignoreDock: true,
              shade: "#f4f3ef"
            });
          }
        }
        plow.sweepLeft = 1.5;
        plow.phase = "bottom";
        plow.dir = -1;
        plow.x = bgW + 60;
        plow.reversing = false;
        plow.reverseCount = 0;
        plow.reverseCooldown = 0;
      }
      return;
    }

    // Phase 2 ("bottom"): drive right-to-left along the bottom floor, bulldozing snow ahead
    const groundY = bgH;
    if (!plow.reversing && bladeX >= -10 && bladeX <= bgW + 10) {
      const bladeIdx = Math.max(
        0,
        Math.min(bottomCols - 1, Math.floor(bladeX / STEP))
      );
      const endIdx = Math.min(bottomCols - 1, bladeIdx + 3);
      let scooped = 0;
      for (let i = bladeIdx; i <= endIdx; i++) {
        if (bottomHeights[i] > 0.15) {
          scooped += bottomHeights[i];
          bottomHeights[i] = 0;
        }
      }
      if (scooped > 0.4) {
        const pushTotal = scooped * 0.72;
        for (let offset = 2; offset <= 7; offset++) {
          const aheadIdx = bladeIdx - offset;
          if (aheadIdx >= 0) {
            bottomHeights[aheadIdx] += pushTotal / 6;
          }
        }
        // Snow pushed past the left edge leaves the screen
        shapePlowPile(bottomHeights, bottomCols, bladeIdx - 1, -1);
        emitSparks(bladeX - 2, groundY - 6, -155, -75, 5, 1.25);
      }
    }

    plowHitBalls(bladeX, plow.x + 36, groundY);

    // Check if snow spilled behind the truck on the bottom floor -> reverse to clean it up!
    if (
      !plow.reversing &&
      plow.reverseCooldown <= 0 &&
      plow.reverseCount < MAX_REVERSALS &&
      !plowDebrisInAir() &&
      plow.x < bgW - 55
    ) {
      const curIdx = Math.max(
        0,
        Math.min(bottomCols - 1, Math.floor(plow.x / STEP))
      );
      let spilledX = -1;
      for (let i = curIdx + 3; i < bottomCols; i++) {
        if (bottomHeights[i] > SPILL_DEPTH) {
          spilledX = i * STEP;
        }
      }
      if (spilledX !== -1) {
        plow.reversing = true;
        plow.reverseUntilX = Math.min(bgW + 20, spilledX + 58);
        plow.reverseCount++;
      }
    } else if (plow.reversing && plow.x >= plow.reverseUntilX) {
      plow.reversing = false;
      plow.reverseCooldown = 0.45;
    }

    if (plowDebrisInAir()) plow.x = Math.max(plow.x, -125);
    if (!plow.reversing && !plowDebrisInAir() && plow.x < -120) {
      plow.active = false;
      plow.sweepLeft = 1.5;
      setButtonBusy(snowplowBtn, false);
    }
  }

  function destroyBall(b, impactVX, impactVY) {
    const ballArea = Math.PI * b.r * b.r;
    const clodCount = Math.max(10, Math.min(28, Math.round(b.r * 1.1)));
    const snowPerClod = ballArea / clodCount;

    for (let k = 0; k < clodCount; k++) {
      const angle = Math.random() * Math.PI * 2;
      const d = Math.random() * b.r * 0.8;
      snowClods.push({
        x: b.x + Math.cos(angle) * d,
        y: b.y + Math.sin(angle) * d,
        vx: (impactVX || 0) * 0.35 + (Math.random() - 0.5) * 110,
        vy: (impactVY || 0) * 0.25 - 30 - Math.random() * 75,
        r: 2.0 + Math.random() * 3.0,
        snowAmount: snowPerClod,
        shade: Math.random() > 0.45 ? "#f2f1ed" : "#e3e4e8"
      });
    }
    emitSparks(b.x, b.y, (impactVX || 0) * 0.3, -45, 10, 1.15);

    const above = b.stackAbove;
    removeBall(b);
    if (above) {
      above.vy = -20;
    }
  }

  function resolveBallCollisions() {
    const held = getPointerVelocity();
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (!a) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (!b) continue;
        if (a.stackBelow === b || b.stackBelow === a) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (a.ghostHeld || b.ghostHeld || a.tumble || b.tumble) continue;
        const dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;
        if (dist >= minDist) continue;

        // Allow gentle vertical placement from above for snowman stacking
        const aAbove = a.y < b.y - b.r * 0.35 && Math.abs(dx) < b.r * 0.85;
        const bAbove = b.y < a.y - a.r * 0.35 && Math.abs(dx) < a.r * 0.85;
        if (
          (a.grabbed && aAbove && a.r <= b.r * 0.98) ||
          (b.grabbed && bAbove && b.r <= a.r * 0.98)
        ) {
          continue;
        }

        const avx = a === grabbedBall ? held.vx : a.vx;
        const avy = a === grabbedBall ? held.vy : a.vy;
        const bvx = b === grabbedBall ? held.vx : b.vx;
        const bvy = b === grabbedBall ? held.vy : b.vy;
        const nx = dist > 0.001 ? dx / dist : 1;
        const ny = dist > 0.001 ? dy / dist : 0;
        const closingSpeed = (avx - bvx) * nx + (avy - bvy) * ny;

        // A real impact lets the bigger ball smash the smaller one; gentle contact only pushes
        // (only balls held or thrown by the user smash anything)
        const aFaster = Math.hypot(avx, avy) >= Math.hypot(bvx, bvy);
        const mover = aFaster ? a : b;
        const harmless = !mover.byHand && !mover.grabbed;
        if (closingSpeed > 45 && !harmless) {
          if (a.r > b.r * 1.15) {
            destroyBall(b, avx, avy);
            j--;
            continue;
          }
          if (b.r > a.r * 1.15) {
            destroyBall(a, bvx, bvy);
            i--;
            break;
          }
        }

        // Otherwise push apart & transfer momentum so balls never pass through each other
        const overlap = minDist - dist;

        if (a.grabbed && !b.grabbed) {
          b.x += nx * overlap;
          b.y += ny * overlap;
          if (b.stackBelow) detachBall(b);
          b.vx = avx * 0.75 + nx * 55;
          b.vy = Math.min(0, avy * 0.4 + ny * 35);
          emitSparks((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, b.vx * 0.3, -25, 3);
        } else if (b.grabbed && !a.grabbed) {
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          if (a.stackBelow) detachBall(a);
          a.vx = bvx * 0.75 - nx * 55;
          a.vy = Math.min(0, bvy * 0.4 - ny * 35);
          emitSparks((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, a.vx * 0.3, -25, 3);
        } else {
          let mA = a.r * a.r;
          let mB = b.r * b.r;
          // A loose ball slides off a snowman without moving it
          const aBuilt = a.stackBelow || a.stackAbove;
          const bBuilt = b.stackBelow || b.stackAbove;
          if (!a.byHand && !aBuilt && bBuilt) mA = 0;
          else if (!b.byHand && !bBuilt && aBuilt) mB = 0;
          if (mA === 0 && Math.abs(nx) < 0.5) a.vx += (nx > 0 ? -1 : 1) * 14;
          if (mB === 0 && Math.abs(nx) < 0.5) b.vx += (nx < 0 ? -1 : 1) * 14;
          const totalM = mA + mB;
          a.x -= nx * overlap * (mB / totalM);
          a.y -= ny * overlap * (mB / totalM);
          b.x += nx * overlap * (mA / totalM);
          b.y += ny * overlap * (mA / totalM);

          const rvx = bvx - avx;
          const rvy = bvy - avy;
          const velAlongNormal = rvx * nx + rvy * ny;
          if (velAlongNormal < 0) {
            const impulse = -(1 + 0.35) * velAlongNormal;
            const ix = impulse * nx;
            const iy = impulse * ny;
            a.vx -= ix * (mB / totalM);
            a.vy -= iy * (mB / totalM);
            b.vx += ix * (mA / totalM);
            b.vy += iy * (mA / totalM);
            if (Math.abs(velAlongNormal) > 35) {
              emitSparks((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, 0, -25, 4);
            }
          }
        }
      }
    }
  }

  let leftSpillAccum = 0;
  let rightSpillAccum = 0;

  function relaxHeightmap(arr, len) {
    if (len < 3) return;
    const maxSlope = 1.45;
    // Angle-of-repose relaxation: only steep slopes slide locally
    for (let p = 0; p < 3; p++) {
      for (let i = 0; i < len - 1; i++) {
        const diff = arr[i] - arr[i + 1];
        if (Math.abs(diff) > maxSlope) {
          const transfer = (Math.abs(diff) - maxSlope) * 0.22;
          if (diff > 0) {
            arr[i] -= transfer;
            arr[i + 1] += transfer;
          } else {
            arr[i] += transfer;
            arr[i + 1] -= transfer;
          }
        }
      }
    }
    // Light curvature smoothing so peaks look soft without spreading snow across the whole floor
    // (the two ends exchange with their neighbour so no snow is lost there)
    let prev = arr[0];
    const endFlow = (arr[len - 2] - arr[len - 1]) * 0.06;
    arr[0] += (arr[1] - arr[0]) * 0.06;
    for (let i = 1; i < len - 1; i++) {
      const cur = arr[i];
      const next = arr[i + 1];
      const laplacian = prev - 2 * cur + next;
      arr[i] = cur + laplacian * 0.06;
      prev = cur;
    }
    arr[len - 1] += endFlow;
  }

  // Snowbanks settle in fixed 60 Hz steps so they behave the same on every display
  let settleAccum = 0;
  function settleSnowbanks() {
    // 1. Natural snowbank physics (angle of repose + curvature rounding)
    relaxHeightmap(heights, cols);
    relaxHeightmap(bottomHeights, bottomCols);

    // 1b. Gentle edge spill: excess snow at the chat box lip cascades down onto the bottom floor
    const maxEdgeSnow = 4;
    if (cols > 2 && !plow.active) {
      if (heights[0] > maxEdgeSnow) {
        const spill = (heights[0] - maxEdgeSnow) * 0.35;
        heights[0] -= spill;
        leftSpillAccum += spill;
        if (leftSpillAccum >= 1.6) {
          const amount = Math.min(leftSpillAccum, 3.2);
          leftSpillAccum -= amount;
          if (snowClods.length < 200) {
            snowClods.push({
              x: dockLeft - 1,
              y: dockTop + dockFlatBottom + dockCornerR * 0.55,
              vx: -4 - Math.random() * 8,
              vy: 18 + Math.random() * 24,
              r: 2.0 + Math.random() * 2.0,
              snowAmount: amount * STEP,
              ignoreDock: true,
              shade: Math.random() > 0.45 ? "#f5f4f0" : "#e6e7eb"
            });
          }
        }
      }
      const last = cols - 1;
      if (heights[last] > maxEdgeSnow) {
        const spill = (heights[last] - maxEdgeSnow) * 0.35;
        heights[last] -= spill;
        rightSpillAccum += spill;
        if (rightSpillAccum >= 1.6) {
          const amount = Math.min(rightSpillAccum, 3.2);
          rightSpillAccum -= amount;
          if (snowClods.length < 200) {
            snowClods.push({
              x: dockLeft + dockW + 1,
              y: dockTop + dockFlatBottom + dockCornerR * 0.55,
              vx: 4 + Math.random() * 8,
              vy: 18 + Math.random() * 24,
              r: 2.0 + Math.random() * 2.0,
              snowAmount: amount * STEP,
              ignoreDock: true,
              shade: Math.random() > 0.45 ? "#f5f4f0" : "#e6e7eb"
            });
          }
        }
      }
    }

  }

  function updatePhysics(dt) {
    updatePlow(dt);

    settleAccum = Math.min(0.05, settleAccum + dt);
    while (settleAccum >= 1 / 60 - 1e-6) {
      settleAccum -= 1 / 60;
      settleSnowbanks();
    }

    // 2. Collapse & edge-spill snow clods falling onto the floor
    const gravity = 640;
    for (let i = snowClods.length - 1; i >= 0; i--) {
      const c = snowClods[i];
      c.vy += gravity * dt;
      c.vx *= 1 - Math.min(0.4, dt * 1.1);
      const prevX = c.x;
      const prevY = c.y;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      // Bounce off the sides of the chat box
      if (!c.ignoreDock && c.y > boxTop + dockCornerR && c.y < boxBottom) {
        const right = dockLeft + dockW;
        if ((prevX <= dockLeft && c.x > dockLeft) || (prevX >= right && c.x < right)) {
          c.x = prevX;
          c.vx *= -0.3;
        }
      }

      if (c.x < -20 || c.x > bgW + 20 || c.y > bgH + 20) {
        snowClods.splice(i, 1);
        continue;
      }

      const surfY = c.ignoreDock
        ? getBottomSnowSurfaceY(c.x)
        : getSnowSurfaceY(c.x, prevY);
      if (c.y >= surfY) {
        depositSnowArea(c.x, c.debris ? 30 : 18, c.snowAmount, c.ignoreDock ? bgH : prevY);
        if (c.ignoreDock && Math.random() < 0.35) {
          emitSparks(c.x, surfY, c.vx * 0.25, -18, 2, 0.9);
        }
        snowClods.splice(i, 1);
      }
    }

    // 3. Sparks physics (runs even if snowEnabled is off so plow spray finishes smoothly)
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        sparks.splice(i, 1);
        continue;
      }
      s.vy += 420 * dt;
      s.vx *= 1 - Math.min(0.4, dt * 1.5);
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    // 4. Snowball physics
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      if (!b || b.grabbed) continue;
      if (b.tumble) {
        updateTumblingBall(b, dt);
        continue;
      }

      if (b.stackAbove && balls.indexOf(b.stackAbove) === -1) {
        b.stackAbove = null;
      }
      if (b.stackBelow) {
        if (balls.indexOf(b.stackBelow) === -1) {
          b.stackBelow = null;
        } else {
          const base = b.stackBelow;
          const targetDist = base.r * 0.72 + b.r * 0.72;
          b.x += (base.x - b.x) * Math.min(1, dt * 18);
          b.y = base.y - targetDist;
          b.vx = 0;
          b.vy = 0;
          continue;
        }
      }

      b.vy += gravity * dt;
      const oldX = b.x;
      const oldY = b.y;
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      if (b.x < b.r + 4) {
        b.x = b.r + 4;
        b.vx = Math.abs(b.vx) * 0.4;
      } else if (b.x > bgW - b.r - 4) {
        b.x = bgW - b.r - 4;
        b.vx = -Math.abs(b.vx) * 0.4;
      }

      if (b.vy > 0 && !b.noStack && tryStackBall(b)) continue;

      const onDock = resolveSupport(b, oldX, oldY);
      const maxY = ballRestY(b.x, b.r, onDock);
      if (b.y >= maxY) {
        b.noStack = false;
        b.y = maxY;
        if (b.vy > 85) {
          emitSparks(b.x, maxY + b.r, b.vx * 0.3, -15, 4);
          b.vy = -b.vy * 0.16;
        } else {
          b.vy = 0;
        }

        b.vx *= Math.pow(0.15, dt);
        if (Math.abs(b.vx) < 3) b.vx = 0;
        if (b.vx === 0 && b.vy === 0) b.byHand = false;

        const rolled = Math.abs(b.x - oldX);
        const dir = Math.sign(b.x - oldX) || 1;
        rollAndGrowBall(b, rolled, dir);
        // Re-clamp after radius growth so the ball never dips into the floor
        b.y = ballRestY(b.x, b.r, onDock);
        // Rounded corners are a slope: balls left there roll off the box
        if (onDock) {
          b.vx += (cornerOffset(b.x) / (dockCornerR + b.r)) * gravity * 0.6 * dt;
        }
      } else {
        b.vx *= 1 - Math.min(0.4, dt * 0.4);
      }
    }

    // 5. Ball-to-ball push & bigger-destroys-smaller collisions
    resolveBallCollisions();

    // 6. Smooth cursor-tracking parallax for snowman eyes & nose
    for (const b of balls) {
      if (b.lookX === undefined) b.lookX = b.lookDir || 0.35;
      if (b.lookY === undefined) b.lookY = 0;
      const tx =
        cursorX !== null
          ? Math.max(-1, Math.min(1, (cursorX - b.x) / 160))
          : b.lookDir || 0.35;
      const ty =
        cursorY !== null
          ? Math.max(-1, Math.min(1, (cursorY - b.y) / 160))
          : 0;
      const ease = Math.min(1, dt * 12);
      b.lookX += (tx - b.lookX) * ease;
      b.lookY += (ty - b.lookY) * ease;
      const wearsHat = b.stackBelow && !b.stackAbove ? 1 : 0;
      b.hatScale = (b.hatScale || 0) + (wearsHat - (b.hatScale || 0)) * ease;
    }

    // 7. Animated ghost builders
    updateGhosts(dt);
  }

  // Christmas trees stand behind the snowballs and snowmen; the plow knocks them down
  const MAX_TREES = 6;
  const LIGHT_COLORS = ["#ffd166", "#ff6b6b", "#6ec6ff", "#8ef0a4", "#ff9f5a"];
  const trees = [];
  let grabbedTree = null;

  function treeFullHeight(t) {
    return (t.onDock ? 78 : Math.min(128, bgH - boxBottom - 20)) * t.size;
  }

  function treeBaseY(t) {
    return t.y !== null ? t.y : t.onDock ? boxTop + 1 : bgH;
  }

  function findTreeAt(x, y) {
    for (let i = trees.length - 1; i >= 0; i--) {
      const t = trees[i];
      if (t.fall) continue;
      const up = (treeBaseY(t) - y) / t.h;
      if (up < 0 || up > 1.04) continue;
      if (Math.abs(x - t.x) <= t.h * 0.36 * (1 - up) + 8) return t;
    }
    return null;
  }

  function grabTree(t, pos) {
    grabbedTree = t;
    t.y = treeBaseY(t);
    t.vy = 0;
    t.gripX = t.x - pos.x;
    t.gripY = t.y - pos.y;
  }

  // While held, the tree follows the pointer and picks the floor it would land on
  function moveTree(pos) {
    const t = grabbedTree;
    t.x = Math.max(30, Math.min(bgW - 30, pos.x + t.gripX));
    t.y = Math.max(t.h * 0.6, Math.min(bgH, pos.y + t.gripY));
    const overBox = t.x > dockLeft && t.x < dockLeft + dockW;
    t.onDock = !isBottomRoomy() || (overBox && t.y < (boxTop + boxBottom) / 2);
  }

  function dropTree() {
    const t = grabbedTree;
    grabbedTree = null;
    if (t.onDock) t.x = Math.max(dockLeft + 34, Math.min(dockLeft + dockW - 34, t.x));
    t.vy = 0;
  }

  function addTree() {
    if (trees.length >= MAX_TREES) return;
    const onDock = !isBottomRoomy() || Math.random() < 0.3;
    const minX = onDock ? dockLeft + 40 : 60;
    const maxX = onDock ? dockLeft + dockW - 40 : bgW - 60;
    // Pick the spot farthest from other trees and snowmen
    let bestX = (minX + maxX) / 2;
    let bestGap = -1;
    for (let k = 0; k < 24; k++) {
      const x = minX + Math.random() * (maxX - minX);
      let gap = Infinity;
      for (const t of trees) if (t.onDock === onDock) gap = Math.min(gap, Math.abs(t.x - x));
      for (const b of balls) {
        if (isOverDockSurface(b.x, b.y) === onDock) gap = Math.min(gap, Math.abs(b.x - x));
      }
      for (const g of ghosts) {
        if (g.onBottom !== onDock) gap = Math.min(gap, Math.abs(g.targetX - x));
      }
      gap = Math.min(gap, 260) + Math.random() * 20;
      if (gap > bestGap) {
        bestGap = gap;
        bestX = x;
      }
    }
    trees.push({
      x: bestX,
      onDock,
      y: null, // base height while held or falling; null once planted
      vy: 0,
      h: 78,
      tilt: 0,
      size: 0.85 + Math.random() * 0.3,
      age: 0,
      snow: 0.25,
      fall: 0,
      fallDir: 1,
      seed: Math.random() * 10
    });
    const added = trees[trees.length - 1];
    added.h = treeFullHeight(added);
    added.lastX = added.x;
    setButtonBusy(treeBtn, trees.length >= MAX_TREES);
    wake();
  }

  function updateTrees(dt) {
    for (let i = trees.length - 1; i >= 0; i--) {
      const t = trees[i];
      t.age += dt;
      t.snow = Math.min(1, t.snow + (dt / 40) * snowAlpha);
      t.h += (treeFullHeight(t) - t.h) * Math.min(1, dt * 10);

      // Lean into the drag, then settle upright
      const speed = t === grabbedTree && dt > 0 ? (t.x - t.lastX) / dt : 0;
      const lean = reduceMotion ? 0 : Math.max(-0.28, Math.min(0.28, speed * 0.0006));
      t.tilt += (lean - t.tilt) * Math.min(1, dt * 9);
      t.lastX = t.x;

      if (t.y !== null && t !== grabbedTree) {
        const floorY = t.onDock ? boxTop + 1 : bgH;
        t.vy += 640 * dt;
        t.y += t.vy * dt;
        if (t.y >= floorY) {
          if (t.vy > 60) {
            emitSparks(t.x - 14, floorY - 2, -45, -10, 5);
            emitSparks(t.x + 14, floorY - 2, 45, -10, 5);
          }
          t.y = null;
          t.vy = 0;
        }
      }
      if (
        !t.fall &&
        t.y === null &&
        plow.active &&
        (plow.phase === "dock") === t.onDock &&
        Math.abs(t.x - (plow.x + plow.dir * 20)) < 30
      ) {
        t.fall = 0.001;
        t.fallDir = plow.dir;
        const baseY = t.onDock ? boxTop : bgH;
        emitSparks(t.x, baseY - 40, plow.dir * 60, -30, 14, 1.2);
      }
      if (t.fall) {
        t.fall += dt;
        if (t.fall > 1) {
          trees.splice(i, 1);
          setButtonBusy(treeBtn, trees.length >= MAX_TREES);
        }
      }
    }
  }

  function drawTree(t, timeSec) {
    const h = t.h;
    const baseY = treeBaseY(t);
    const p = Math.min(1, t.age / 0.7);
    // Pops up with a small overshoot
    const grow = reduceMotion ? 1 : 1 + 2.7 * Math.pow(p - 1, 3) + 1.7 * Math.pow(p - 1, 2);
    if (grow <= 0.01) return;

    if (t.y !== null) {
      // Shadow marks where a lifted tree will land
      const surfY = getSnowSurfaceY(t.x, t.onDock ? boxTop : bgH);
      const near = Math.max(0.25, 1 - Math.max(0, surfY - t.y) / 260);
      drawGroundShadow(t.x, surfY, h * 0.3 * near, 0.32 * near, 0.12);
    }

    bgCtx.save();
    if (t.onDock && !t.fall && t.y === null) {
      // The snowbank on the chat box covers the foot of the tree
      bgCtx.beginPath();
      bgCtx.moveTo(t.x - h, 0);
      for (let x = t.x - h; x <= t.x + h; x += STEP) {
        const cx = Math.max(dockLeft, Math.min(dockLeft + dockW, x));
        bgCtx.lineTo(x, getSnowSurfaceY(cx, boxTop) + 1);
      }
      bgCtx.lineTo(t.x + h, 0);
      bgCtx.closePath();
      bgCtx.clip();
    }
    bgCtx.translate(t.x, baseY);
    bgCtx.rotate(t.tilt);
    if (t.fall) {
      const f = Math.min(1, t.fall / 0.55);
      bgCtx.rotate(t.fallDir * f * f * 1.5);
      bgCtx.globalAlpha = Math.max(0, Math.min(1, (1 - t.fall) / 0.4));
    }
    bgCtx.scale(grow, grow);
    const baseAlpha = bgCtx.globalAlpha;

    bgCtx.fillStyle = "#5a3f2d";
    bgCtx.fillRect(-h * 0.045, -h * 0.16, h * 0.09, h * 0.16);

    // [bottom, top, half width] of each tier, bottom first, as fractions of the height
    const tiers = [
      [0.12, 0.52, 0.34],
      [0.34, 0.74, 0.27],
      [0.57, 0.95, 0.19]
    ];
    for (const [y0, y1, w] of tiers) {
      const yb = -h * y0,
        yt = -h * y1,
        hw = h * w;
      const g = bgCtx.createLinearGradient(-hw, 0, hw, 0);
      g.addColorStop(0, "#2f7d55");
      g.addColorStop(0.5, "#23664a");
      g.addColorStop(1, "#164636");
      bgCtx.fillStyle = g;
      bgCtx.beginPath();
      bgCtx.moveTo(0, yt);
      bgCtx.quadraticCurveTo(hw * 0.28, yb - (yb - yt) * 0.35, hw, yb);
      // Scalloped lower edge
      for (let k = 0; k < 4; k++) {
        const x1 = hw - (k + 1) * (hw / 2);
        bgCtx.quadraticCurveTo(x1 + hw * 0.25, yb + h * 0.045, x1, yb);
      }
      bgCtx.quadraticCurveTo(-hw * 0.28, yb - (yb - yt) * 0.35, 0, yt);
      bgCtx.fill();

      // Snow resting on the branch tips, building up while it snows
      bgCtx.strokeStyle = "rgba(240, 246, 255, 0.92)";
      bgCtx.lineCap = "round";
      bgCtx.lineWidth = h * (0.012 + 0.024 * t.snow);
      for (const side of [-1, 1]) {
        bgCtx.beginPath();
        bgCtx.moveTo(side * hw * 0.94, yb - h * 0.012);
        bgCtx.quadraticCurveTo(side * hw * 0.62, yb - h * 0.055, side * hw * 0.42, yb - h * 0.125);
        bgCtx.stroke();
      }
    }

    // String lights along each tier, twinkling out of step
    let n = 0;
    for (const [y0, , w] of tiers) {
      const count = w > 0.3 ? 5 : w > 0.2 ? 4 : 3;
      for (let k = 0; k < count; k++) {
        const u = (k + 0.5) / count - 0.5;
        const x = u * 1.45 * h * w;
        const y = -h * (y0 + 0.055 - Math.abs(u) * 0.05 + (k % 2) * 0.045);
        const glow = reduceMotion ? 0.85 : 0.55 + 0.45 * Math.sin(timeSec * 2.4 + n * 2.1 + t.seed);
        bgCtx.fillStyle = LIGHT_COLORS[n % LIGHT_COLORS.length];
        bgCtx.globalAlpha = baseAlpha * glow * 0.28;
        bgCtx.beginPath();
        bgCtx.arc(x, y, h * 0.045, 0, Math.PI * 2);
        bgCtx.fill();
        bgCtx.globalAlpha = baseAlpha * (0.45 + 0.55 * glow);
        bgCtx.beginPath();
        bgCtx.arc(x, y, h * 0.018, 0, Math.PI * 2);
        bgCtx.fill();
        n++;
      }
    }

    // Star
    const starY = -h * 0.96;
    const halo = bgCtx.createRadialGradient(0, starY, 0, 0, starY, h * 0.2);
    halo.addColorStop(0, "rgba(255, 214, 110, 0.5)");
    halo.addColorStop(1, "rgba(255, 214, 110, 0)");
    bgCtx.globalAlpha = baseAlpha;
    bgCtx.fillStyle = halo;
    bgCtx.fillRect(-h * 0.2, starY - h * 0.2, h * 0.4, h * 0.4);
    bgCtx.fillStyle = "#ffd76a";
    bgCtx.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const rad = h * (k % 2 ? 0.028 : 0.065);
      bgCtx.lineTo(Math.cos(a) * rad, starY + Math.sin(a) * rad);
    }
    bgCtx.closePath();
    bgCtx.fill();
    bgCtx.restore();
  }

  const FRONT_DEPTH = 0.72;
  let softFlake = null;
  function drawFlake(f) {
    bgCtx.globalAlpha = f.alpha * snowAlpha;
    if (f.depth < 0.45) {
      // Distant flakes are out of focus
      const size = f.r * 4.4;
      bgCtx.drawImage(softFlake, f.x - size / 2, f.y - size / 2, size, size);
    } else {
      bgCtx.fillStyle = "#f5f7fa";
      bgCtx.beginPath();
      bgCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      bgCtx.fill();
    }
    bgCtx.globalAlpha = 1;
  }

  // Aurora curtains: each ribbon is a cached vertical ray, repeated along a waving lower hem
  const ribbons = [
    { y: 0.3, amp: 26, freq: 0.0042, speed: 0.32, h: 190, alpha: 0.34, colors: ["168, 85, 247", "45, 212, 191", "74, 245, 165"] },
    { y: 0.24, amp: 34, freq: 0.0031, speed: -0.24, h: 170, alpha: 0.26, colors: ["217, 70, 239", "99, 102, 241", "56, 189, 248"] },
    { y: 0.36, amp: 20, freq: 0.0056, speed: 0.42, h: 130, alpha: 0.2, colors: ["129, 140, 248", "52, 211, 153", "134, 239, 172"] }
  ];
  const stars = [];

  function buildSprites() {
    softFlake = document.createElement("canvas");
    softFlake.width = softFlake.height = 32;
    const fCtx = softFlake.getContext("2d");
    const fGrad = fCtx.createRadialGradient(16, 16, 0, 16, 16, 16);
    fGrad.addColorStop(0, "rgba(236, 242, 252, 1)");
    fGrad.addColorStop(0.35, "rgba(236, 242, 252, 0.6)");
    fGrad.addColorStop(1, "rgba(236, 242, 252, 0)");
    fCtx.fillStyle = fGrad;
    fCtx.fillRect(0, 0, 32, 32);

    for (const rib of ribbons) {
      rib.ray = document.createElement("canvas");
      rib.ray.width = 1;
      rib.ray.height = 128;
      const rCtx = rib.ray.getContext("2d");
      const grad = rCtx.createLinearGradient(0, 0, 0, 128);
      grad.addColorStop(0, `rgba(${rib.colors[0]}, 0)`);
      grad.addColorStop(0.4, `rgba(${rib.colors[0]}, 0.3)`);
      grad.addColorStop(0.7, `rgba(${rib.colors[1]}, 0.65)`);
      grad.addColorStop(0.9, `rgba(${rib.colors[2]}, 1)`);
      grad.addColorStop(1, `rgba(${rib.colors[2]}, 0)`);
      rCtx.fillStyle = grad;
      rCtx.fillRect(0, 0, 1, 128);
    }

    for (let i = 0; i < 80; i++) {
      const y = Math.random();
      stars.push({
        x: Math.random(),
        y: y * 0.6,
        r: 0.5 + Math.random() * 0.9,
        alpha: (0.35 + Math.random() * 0.6) * (1 - y * 0.7),
        speed: 0.8 + Math.random() * 2.2,
        phase: Math.random() * Math.PI * 2
      });
    }
  }

  function drawAurora(timeSec) {
    if (auroraAlpha <= 0.01) return;
    bgCtx.save();
    bgCtx.fillStyle = "#eaf1ff";
    for (const st of stars) {
      const twinkle = 0.6 + 0.4 * Math.sin(timeSec * st.speed + st.phase);
      bgCtx.globalAlpha = auroraAlpha * st.alpha * twinkle;
      bgCtx.beginPath();
      bgCtx.arc(st.x * bgW, st.y * bgH, st.r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    bgCtx.globalCompositeOperation = "screen";
    const colW = 4;
    for (const rib of ribbons) {
      const t = timeSec * rib.speed;
      for (let x = 0; x < bgW; x += colW) {
        const hem =
          bgH * rib.y +
          Math.sin(x * rib.freq + t) * rib.amp +
          Math.sin(x * rib.freq * 2.7 - t * 1.4) * rib.amp * 0.35;
        // Slow bands decide where the curtain is lit; fine folds give it vertical rays
        const band = 0.5 + 0.5 * Math.sin(x * rib.freq * 1.3 - t * 0.8 + rib.h);
        const folds =
          0.72 +
          0.18 * Math.sin(x * 0.055 + t * 2.1) +
          0.1 * Math.sin(x * 0.13 - t * 2.8);
        bgCtx.globalAlpha = auroraAlpha * rib.alpha * (0.15 + 0.85 * band) * folds;
        const h = rib.h * (0.75 + 0.35 * folds);
        bgCtx.drawImage(rib.ray, x, hem - h, colW, h);
      }
    }

    // Fade out toward the page header so the curtains never end in a hard line
    const fade = bgCtx.createLinearGradient(0, 44, 0, 150);
    fade.addColorStop(0, "rgba(0, 0, 0, 1)");
    fade.addColorStop(1, "rgba(0, 0, 0, 0)");
    bgCtx.globalCompositeOperation = "destination-out";
    bgCtx.globalAlpha = 1;
    bgCtx.fillStyle = fade;
    bgCtx.fillRect(0, 0, bgW, 150);
    bgCtx.restore();
  }

  // Tiny glints fixed to the snow surface that catch the light now and then
  function drawSparkles(timeSec) {
    const glint = (x, top, depth, i) => {
      const seed = Math.abs(Math.sin(i * 127.1 + 11.7) * 43758.5453) % 1;
      const inset = 2 + seed * 9;
      if (depth < inset + 1) return;
      const wave = Math.sin(timeSec * (0.7 + seed * 1.1) + seed * 40);
      const a = reduceMotion ? seed * 0.35 : Math.pow(Math.max(0, wave), 14);
      if (a < 0.04) return;
      const y = top + inset;
      const size = 1.2 + seed * 1.6;
      bgCtx.globalAlpha = a * 0.95;
      bgCtx.fillStyle = seed > 0.5 ? "#ffffff" : "#8fc0ff";
      bgCtx.beginPath();
      bgCtx.moveTo(x, y - size);
      bgCtx.quadraticCurveTo(x, y, x + size, y);
      bgCtx.quadraticCurveTo(x, y, x, y + size);
      bgCtx.quadraticCurveTo(x, y, x - size, y);
      bgCtx.quadraticCurveTo(x, y, x, y - size);
      bgCtx.fill();
    };
    if (bottomSnowMax > 3) {
      for (let i = 2; i < bottomCols; i += 4) {
        glint(i * STEP, bgH - bottomHeights[i], bottomHeights[i], i);
      }
    }
    if (dockSnowMax > 3) {
      for (let i = 4; i < cols - 4; i += 4) {
        const x = i * STEP;
        const depth = getDockSnowDepth(x);
        glint(dockLeft + x, boxTop + getDockCornerDrop(x) - depth, depth, i + 500);
      }
    }
    bgCtx.globalAlpha = 1;
  }

  function drawGroundShadow(x, y, halfWidth, alpha, flatness = 0.2) {
    bgCtx.fillStyle = `rgba(20, 28, 48, ${alpha.toFixed(3)})`;
    for (const k of [1, 0.72]) {
      bgCtx.beginPath();
      bgCtx.ellipse(x, y, halfWidth * k, Math.max(1.5, halfWidth * flatness * k), 0, 0, Math.PI * 2);
      bgCtx.fill();
    }
  }

  // Shadows shrink and fade as a ball rises, so its height above the ground is readable
  function drawContactShadows() {
    for (const b of balls) {
      if (b.stackBelow) continue;
      const surfY = getSnowSurfaceY(b.x, b.y);
      const lift = Math.max(0, surfY - (b.y + b.r));
      const near = 1 - lift / 110;
      if (near <= 0) continue;
      drawGroundShadow(b.x, surfY, b.r * (0.65 + 0.4 * near), 0.26 * near);
    }
  }

  // Warm pool of light on the snow in front of the plow, following the snow surface
  function drawHeadlightGlow(groundY) {
    const reach = 150;
    const startX = plow.x + plow.dir * 40;
    const grad = bgCtx.createLinearGradient(startX, 0, startX + plow.dir * reach, 0);
    grad.addColorStop(0, "rgba(255, 186, 84, 0.6)");
    grad.addColorStop(0.4, "rgba(255, 200, 112, 0.34)");
    grad.addColorStop(1, "rgba(255, 214, 140, 0)");
    const top = [];
    for (let d = 0; d <= reach; d += STEP) {
      const x = startX + plow.dir * d;
      if (plow.phase === "dock" && (x < dockLeft || x > dockLeft + dockW)) continue;
      const drop = plow.phase === "dock" ? getDockCornerDrop(x - dockLeft) : 0;
      top.push([x, getSnowSurfaceY(x, groundY), groundY + drop]);
    }
    if (top.length < 2) return;
    bgCtx.fillStyle = grad;
    bgCtx.beginPath();
    top.forEach(([x, y], i) => (i ? bgCtx.lineTo(x, y) : bgCtx.moveTo(x, y)));
    for (let i = top.length - 1; i >= 0; i--) {
      bgCtx.lineTo(top[i][0], Math.min(top[i][2], top[i][1] + 22));
    }
    bgCtx.closePath();
    bgCtx.fill();
  }

  function drawSnowplow(timeSec) {
    if (!plow.active) return;
    const x = plow.x;
    const groundY = plow.phase === "bottom" ? bgH : dockTop + dockFlatBottom;

    bgCtx.save();
    if (plow.phase === "dock") {
      // Clip to the chat box width so the vehicle never floats in empty air outside the floor
      bgCtx.beginPath();
      bgCtx.rect(dockLeft, 0, dockW, bgH);
      bgCtx.clip();
    }
    drawHeadlightGlow(groundY);
    drawGroundShadow(x + plow.dir * 3, groundY - 0.5, 42, 0.3, 0.06);
    bgCtx.translate(x, groundY);
    if (plow.dir < 0) bgCtx.scale(-1, 1);

    const beam = bgCtx.createLinearGradient(34, -18, 125, -4);
    beam.addColorStop(0, "rgba(255, 224, 140, 0.32)");
    beam.addColorStop(1, "rgba(255, 224, 140, 0)");
    bgCtx.fillStyle = beam;
    bgCtx.beginPath();
    bgCtx.moveTo(32, -17);
    bgCtx.lineTo(125, -32);
    bgCtx.lineTo(125, 2);
    bgCtx.closePath();
    bgCtx.fill();

    bgCtx.fillStyle = "#d96540";
    bgCtx.beginPath();
    bgCtx.roundRect(-34, -22, 34, 14, 3);
    bgCtx.fill();

    // Reverse tail-light indicator when backing up to clean spilled snow
    if (plow.reversing) {
      bgCtx.fillStyle = "rgba(255, 255, 230, 0.95)";
      bgCtx.beginPath();
      bgCtx.arc(-34, -14, 3, 0, Math.PI * 2);
      bgCtx.fill();
    }

    bgCtx.fillStyle = "#e2724d";
    bgCtx.beginPath();
    bgCtx.roundRect(-2, -32, 34, 24, [5, 8, 3, 3]);
    bgCtx.fill();

    bgCtx.fillStyle = "#26303d";
    bgCtx.beginPath();
    bgCtx.roundRect(6, -28, 20, 12, [3, 6, 2, 2]);
    bgCtx.fill();

    const blink = reduceMotion ? 1 : 0.5 + 0.5 * Math.sin(timeSec * 14);
    bgCtx.fillStyle = `rgba(255, 195, 60, ${0.55 + blink * 0.45})`;
    bgCtx.beginPath();
    bgCtx.arc(10, -35, 3.5, 0, Math.PI * 2);
    bgCtx.fill();

    bgCtx.strokeStyle = "#8a929e";
    bgCtx.lineWidth = 3;
    bgCtx.beginPath();
    bgCtx.moveTo(30, -10);
    bgCtx.lineTo(39, -10);
    bgCtx.stroke();

    bgCtx.fillStyle = "#c9cfd8";
    bgCtx.beginPath();
    bgCtx.moveTo(36, -22);
    bgCtx.quadraticCurveTo(46, -12, 46, 0);
    bgCtx.lineTo(38, 0);
    bgCtx.quadraticCurveTo(38, -10, 33, -20);
    bgCtx.closePath();
    bgCtx.fill();

    for (const wx of [-20, 16]) {
      bgCtx.fillStyle = "#1f2226";
      bgCtx.beginPath();
      bgCtx.arc(wx, -6, 6.5, 0, Math.PI * 2);
      bgCtx.fill();
      bgCtx.fillStyle = "#9aa1ac";
      bgCtx.beginPath();
      bgCtx.arc(wx, -6, 2.5, 0, Math.PI * 2);
      bgCtx.fill();
    }

    bgCtx.restore();
  }

  function drawBottomSnowbank() {
    if (bottomCols < 2) return;
    let maxH = 0;
    for (let i = 0; i < bottomCols; i++) {
      if (bottomHeights[i] > maxH) maxH = bottomHeights[i];
    }
    bottomSnowMax = maxH;
    if (maxH < 0.35) return;

    bgCtx.save();
    bgCtx.beginPath();
    bgCtx.moveTo(0, bgH);
    bgCtx.lineTo(0, bgH - bottomHeights[0]);

    for (let i = 0; i < bottomCols - 1; i++) {
      const x0 = i * STEP;
      const y0 = bgH - bottomHeights[i];
      const x1 = (i + 1) * STEP;
      const y1 = bgH - bottomHeights[i + 1];
      bgCtx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
    }

    const lastX = (bottomCols - 1) * STEP;
    const lastY = bgH - bottomHeights[bottomCols - 1];
    bgCtx.lineTo(lastX, lastY);
    bgCtx.lineTo(bgW, lastY);
    bgCtx.lineTo(bgW, bgH);
    bgCtx.closePath();

    const grad = bgCtx.createLinearGradient(0, bgH - Math.max(40, maxH), 0, bgH);
    grad.addColorStop(0, "#f8faff");
    grad.addColorStop(0.55, "#e2eaf6");
    grad.addColorStop(1, "#b4c5de");
    bgCtx.fillStyle = grad;
    bgCtx.fill();

    if (grainPattern) {
      bgCtx.fillStyle = grainPattern;
      bgCtx.fill();
    }

    bgCtx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    bgCtx.lineWidth = 1.5;
    bgCtx.stroke();

    bgCtx.restore();
  }

  function drawSnowbank() {
    if (cols < 2) return;
    let maxH = 0;
    for (let i = 0; i < cols; i++) {
      if (heights[i] > maxH) maxH = heights[i];
    }
    dockSnowMax = maxH;
    if (maxH < 0.35) return;

    dockCtx.save();
    dockCtx.beginPath();

    const getTopY = (i) => {
      const x = Math.min(dockW, i * STEP);
      return dockFlatBottom + getDockCornerDrop(x) - heights[i] * dockEdgeTaper(x);
    };

    // Start at bottom-left curved corner, trace top snow curve, then trace bottom along chat box's rounded top edge
    dockCtx.moveTo(0, dockFlatBottom + dockCornerR);
    dockCtx.lineTo(0, getTopY(0));

    for (let i = 0; i < cols - 1; i++) {
      const x0 = i * STEP;
      const y0 = getTopY(i);
      const x1 = Math.min(dockW, (i + 1) * STEP);
      const y1 = getTopY(i + 1);
      dockCtx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
    }

    const lastX = Math.min(dockW, (cols - 1) * STEP);
    const lastY = getTopY(cols - 1);
    dockCtx.lineTo(lastX, lastY);
    dockCtx.lineTo(dockW, lastY);

    // Trace the chat box's rounded top-right corner, flat top, and rounded top-left corner
    dockCtx.lineTo(dockW, dockFlatBottom + dockCornerR);
    dockCtx.arcTo(dockW, dockFlatBottom, dockW - dockCornerR, dockFlatBottom, dockCornerR);
    dockCtx.lineTo(dockCornerR, dockFlatBottom);
    dockCtx.arcTo(0, dockFlatBottom, 0, dockFlatBottom + dockCornerR, dockCornerR);
    dockCtx.closePath();

    const grad = dockCtx.createLinearGradient(0, dockFlatBottom - 60, 0, dockFlatBottom + dockCornerR);
    grad.addColorStop(0, "#f8faff");
    grad.addColorStop(0.55, "#e2eaf6");
    grad.addColorStop(1, "#b4c5de");
    dockCtx.fillStyle = grad;
    dockCtx.fill();

    if (grainPattern) {
      dockCtx.fillStyle = grainPattern;
      dockCtx.fill();
    }

    dockCtx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    dockCtx.lineWidth = 1.5;
    dockCtx.stroke();

    dockCtx.restore();
  }

  function drawSantaHat(b, timeSec) {
    const grow = b.hatScale || 0;
    if (grow < 0.02) return;
    const k = (b.r / 12) * grow;
    bgCtx.save();
    bgCtx.translate(b.x, b.y + b.r * 0.12);
    bgCtx.scale(k, k);
    const flutter = reduceMotion ? 0 : Math.sin(timeSec * 2.2 + b.id) * 0.6;
    drawGhostHat(GHOST_OUTFITS[0], b.id % 2 ? 0.95 : -0.95, flutter);
    bgCtx.restore();
  }

  function drawSleeves(b, colors) {
    bgCtx.lineCap = "round";
    for (const side of [-1, 1]) {
      const at = (rx, ry) => [b.x + side * b.r * rx, b.y - b.r * ry];
      bgCtx.strokeStyle = side < 0 ? colors.main : colors.dark;
      bgCtx.lineWidth = b.r * 0.34;
      bgCtx.beginPath();
      bgCtx.moveTo(...at(0.8, 0.06));
      bgCtx.lineTo(...at(1.18, 0.29));
      bgCtx.stroke();
      // Cuff
      bgCtx.strokeStyle = colors.trim;
      bgCtx.lineWidth = b.r * 0.16;
      bgCtx.beginPath();
      bgCtx.moveTo(...at(1.17, 0.45));
      bgCtx.lineTo(...at(1.31, 0.2));
      bgCtx.stroke();
    }
  }

  // A coat or a knitted sweater fitted to the round body
  function drawSnowmanClothes(b, style) {
    const c = style.colors;
    const u = b.r;
    bgCtx.save();
    bgCtx.beginPath();
    bgCtx.arc(b.x, b.y, u * 1.02, 0, Math.PI * 2);
    bgCtx.clip();
    bgCtx.translate(b.x, b.y);

    const cloth = bgCtx.createRadialGradient(-u * 0.3, -u * 0.35, u * 0.1, 0, 0, u * 1.05);
    cloth.addColorStop(0, c.main);
    cloth.addColorStop(0.55, c.main);
    cloth.addColorStop(1, c.dark);
    bgCtx.fillStyle = cloth;
    bgCtx.beginPath();
    bgCtx.moveTo(-u * 1.1, -u * 1.1);
    bgCtx.lineTo(u * 1.1, -u * 1.1);
    bgCtx.lineTo(u * 1.1, u * 0.62);
    bgCtx.quadraticCurveTo(0, u * 1.0, -u * 1.1, u * 0.62);
    bgCtx.closePath();
    bgCtx.fill();

    bgCtx.strokeStyle = c.trim;
    bgCtx.lineJoin = "round";
    const curve = (y, width) => {
      bgCtx.lineWidth = width;
      bgCtx.beginPath();
      bgCtx.moveTo(-u * 1.1, u * y);
      bgCtx.quadraticCurveTo(0, u * (y + 0.38), u * 1.1, u * y);
      bgCtx.stroke();
    };
    curve(0.62, u * 0.17);
    if (style.clothes === "coat") {
      bgCtx.lineWidth = u * 0.2;
      bgCtx.globalAlpha = 0.95;
      bgCtx.beginPath();
      bgCtx.moveTo(0, -u);
      bgCtx.lineTo(0, u * 0.8);
      bgCtx.stroke();
    } else {
      // Nordic zigzag between two thin stripes
      bgCtx.globalAlpha = 0.9;
      curve(-0.28, u * 0.06);
      curve(0.26, u * 0.06);
      bgCtx.lineWidth = u * 0.08;
      bgCtx.beginPath();
      for (let k = -6; k <= 6; k++) {
        const x = k / 6;
        const y = 0.18 - 0.19 * x * x + (k % 2 ? 0.1 : -0.1);
        if (k === -6) bgCtx.moveTo(x * u, y * u);
        else bgCtx.lineTo(x * u, y * u);
      }
      bgCtx.stroke();
    }
    bgCtx.restore();
  }

  // String lights wrapped around the body of the bigger snowmen
  function drawSnowmanLights(b, index, timeSec) {
    const u = b.r;
    const rows = index === 0 ? [-0.3, 0.22] : [0.3];
    bgCtx.save();
    bgCtx.lineCap = "round";
    rows.forEach((row, n) => {
      const half = Math.sqrt(1 - row * row);
      bgCtx.strokeStyle = "rgba(38, 70, 52, 0.85)";
      bgCtx.lineWidth = Math.max(0.8, u * 0.035);
      bgCtx.beginPath();
      bgCtx.moveTo(b.x - u * half, b.y + u * row);
      bgCtx.quadraticCurveTo(b.x, b.y + u * (row + 0.62), b.x + u * half, b.y + u * row);
      bgCtx.stroke();
      const count = index === 0 ? 7 : 5;
      for (let k = 0; k < count; k++) {
        const t = (k + 0.5) / count;
        const x = b.x + u * half * (2 * t - 1);
        const y = b.y + u * (row + 0.62 * 2 * t * (1 - t)) + u * 0.05;
        const glow = reduceMotion
          ? 0.85
          : 0.55 + 0.45 * Math.sin(timeSec * 2.6 + k * 2.1 + n * 1.3 + index + b.id);
        bgCtx.fillStyle = LIGHT_COLORS[(k + n * 2 + index) % LIGHT_COLORS.length];
        bgCtx.globalAlpha = 0.4 * glow;
        bgCtx.beginPath();
        bgCtx.arc(x, y, u * 0.19, 0, Math.PI * 2);
        bgCtx.fill();
        bgCtx.globalAlpha = 0.6 + 0.4 * glow;
        bgCtx.beginPath();
        bgCtx.arc(x, y, Math.max(1.2, u * 0.075), 0, Math.PI * 2);
        bgCtx.fill();
      }
    });
    bgCtx.restore();
  }

  function drawTopHat(b) {
    const grow = b.hatScale || 0;
    if (grow < 0.02) return;
    const u = b.r;
    bgCtx.save();
    bgCtx.translate(b.x + u * 0.1, b.y - u * 0.74);
    bgCtx.rotate(0.12);
    bgCtx.scale(grow, grow);
    const felt = bgCtx.createLinearGradient(-u * 0.55, 0, u * 0.55, 0);
    felt.addColorStop(0, "#4a5160");
    felt.addColorStop(0.45, "#343a47");
    felt.addColorStop(1, "#20242d");
    bgCtx.fillStyle = felt;
    bgCtx.beginPath();
    bgCtx.roundRect(-u * 0.52, -u * 0.92, u * 1.04, u * 0.95, u * 0.1);
    bgCtx.fill();
    bgCtx.fillStyle = "#d96540";
    bgCtx.fillRect(-u * 0.52, -u * 0.27, u * 1.04, u * 0.2);
    bgCtx.fillStyle = felt;
    bgCtx.beginPath();
    bgCtx.roundRect(-u * 0.88, -u * 0.09, u * 1.76, u * 0.18, u * 0.09);
    bgCtx.fill();
    // Dusting of snow on the crown
    bgCtx.fillStyle = "#f4f8ff";
    bgCtx.beginPath();
    bgCtx.ellipse(-u * 0.06, -u * 0.92, u * 0.42, u * 0.1, 0, 0, Math.PI * 2);
    bgCtx.fill();
    bgCtx.restore();
  }

  function drawBallAndFeatures(b, timeSec) {
    const { chain, index, length } = getChainInfo(b);
    const style = length >= 2 ? snowmanStyle(chain[0]) : null;
    const isSnowman = length >= 2;
    const isTop = index === length - 1;
    const isMid = length >= 3 ? index === length - 2 : index === 0;
    const scale = b.r / 12;

    if (isSnowman && isMid) {
      bgCtx.strokeStyle = "#4d382c";
      bgCtx.lineWidth = Math.max(1.4, 1.8 * scale);
      bgCtx.lineCap = "round";

      bgCtx.beginPath();
      bgCtx.moveTo(b.x - b.r * 0.85, b.y - b.r * 0.1);
      bgCtx.lineTo(b.x - b.r * 1.55, b.y - b.r * 0.55);
      bgCtx.moveTo(b.x - b.r * 1.32, b.y - b.r * 0.4);
      bgCtx.lineTo(b.x - b.r * 1.46, b.y - b.r * 0.72);
      bgCtx.stroke();

      bgCtx.beginPath();
      bgCtx.moveTo(b.x + b.r * 0.85, b.y - b.r * 0.1);
      bgCtx.lineTo(b.x + b.r * 1.55, b.y - b.r * 0.55);
      bgCtx.moveTo(b.x + b.r * 1.32, b.y - b.r * 0.4);
      bgCtx.lineTo(b.x + b.r * 1.46, b.y - b.r * 0.72);
      bgCtx.stroke();
      if (style.clothes) drawSleeves(b, style.colors);
    }

    const g = bgCtx.createRadialGradient(
      b.x - b.r * 0.28,
      b.y - b.r * 0.28,
      b.r * 0.1,
      b.x,
      b.y,
      b.r
    );
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.6, "#edf2fa");
    g.addColorStop(1, "#bccbe2");
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    bgCtx.fill();

    // Soft surface dents turn with the ball so it visibly rolls
    if (!isSnowman) {
      const rot = b.rot || 0;
      bgCtx.fillStyle = "rgba(150, 158, 172, 0.28)";
      for (const [angle, reach, size] of [[0.4, 0.55, 0.13], [2.3, 0.42, 0.17], [4.1, 0.62, 0.1]]) {
        bgCtx.beginPath();
        bgCtx.arc(
          b.x + Math.cos(rot + angle) * b.r * reach,
          b.y + Math.sin(rot + angle) * b.r * reach,
          b.r * size,
          0,
          Math.PI * 2
        );
        bgCtx.fill();
      }
    }

    if (isSnowman && isMid && style.clothes) drawSnowmanClothes(b, style);
    if (isSnowman && !isTop && style.lights) drawSnowmanLights(b, index, timeSec);

    if (isSnowman && !isTop) {
      // Soft shade where the ball above rests on this one
      const above = b.stackAbove;
      bgCtx.save();
      bgCtx.beginPath();
      bgCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      bgCtx.clip();
      bgCtx.fillStyle = "rgba(52, 74, 120, 0.2)";
      bgCtx.beginPath();
      bgCtx.arc(above.x, above.y + above.r * 0.16, above.r * 1.02, 0, Math.PI * 2);
      bgCtx.fill();
      bgCtx.restore();
    }

    if (isSnowman && isMid) {
      // Coal buttons
      for (const [bx, by] of [[0.02, -0.08], [-0.02, 0.26], [0.03, 0.6]]) {
        const cx = b.x + b.r * bx;
        const cy = b.y + b.r * by;
        const size = Math.max(1.1, b.r * 0.085);
        bgCtx.fillStyle = style.clothes ? "#f2c14e" : "#23262c";
        bgCtx.beginPath();
        bgCtx.arc(cx, cy, size, 0, Math.PI * 2);
        bgCtx.fill();
        bgCtx.fillStyle = "rgba(255, 255, 255, 0.45)";
        bgCtx.beginPath();
        bgCtx.arc(cx - size * 0.3, cy - size * 0.35, size * 0.28, 0, Math.PI * 2);
        bgCtx.fill();
      }
    }

    if (length >= 3 && isTop) {
      const neckY = b.y + b.r * 0.82;
      const flutter = reduceMotion ? 0 : Math.sin(timeSec * 2.6 + b.id) * 2.0 * scale;
      bgCtx.fillStyle = style.clothes ? style.colors.trim : "#d96540";
      bgCtx.beginPath();
      bgCtx.roundRect(
        b.x - b.r * 0.9,
        neckY - 2.4 * scale,
        b.r * 1.8,
        4.8 * scale,
        2.4 * scale
      );
      bgCtx.fill();

      bgCtx.beginPath();
      bgCtx.moveTo(b.x + b.r * 0.15, neckY + 1 * scale);
      bgCtx.quadraticCurveTo(
        b.x + b.r * 0.52 + flutter * 0.3,
        neckY + 6.5 * scale,
        b.x + b.r * 0.42 + flutter * 0.5,
        neckY + 12 * scale
      );
      bgCtx.lineTo(b.x + b.r * 0.05 + flutter * 0.4, neckY + 11 * scale);
      bgCtx.closePath();
      bgCtx.fill();
    }

    if (isSnowman && isTop) {
      const lx = b.lookX !== undefined ? b.lookX : (b.lookDir || 0.35);
      const ly = b.lookY !== undefined ? b.lookY : 0;

      bgCtx.fillStyle = "#202226";
      const eyeY = b.y - b.r * 0.18 + ly * 1.9 * scale;
      const spread = b.r * 0.34;
      const eyeR = Math.max(1.2, 1.5 * scale);
      bgCtx.beginPath();
      bgCtx.arc(b.x - spread + lx * 2.6 * scale, eyeY, eyeR, 0, Math.PI * 2);
      bgCtx.arc(b.x + spread + lx * 2.6 * scale, eyeY, eyeR, 0, Math.PI * 2);
      bgCtx.fill();

      bgCtx.fillStyle = "#e8702a";
      const noseBaseX = b.x + lx * 2.4 * scale;
      const noseBaseY = b.y + b.r * 0.04 + ly * 1.6 * scale;
      const tipDirX = Math.abs(lx) < 0.08 ? 0.35 : lx;
      const tipX = noseBaseX + tipDirX * 6.5 * scale;
      const tipY = noseBaseY + (0.08 + ly * 0.22) * b.r;
      bgCtx.beginPath();
      bgCtx.moveTo(noseBaseX, noseBaseY - b.r * 0.08);
      bgCtx.lineTo(tipX, tipY);
      bgCtx.lineTo(noseBaseX, noseBaseY + b.r * 0.14);
      bgCtx.closePath();
      bgCtx.fill();
      if (style.hat === "santa") drawSantaHat(b, timeSec);
      else drawTopHat(b);
    }
  }

  // The loop sleeps once everything has settled; any interaction wakes it
  let loopRunning = false;
  let idleLeft = 0;
  function wake() {
    idleLeft = 4;
    if (loopRunning) return;
    loopRunning = true;
    lastTime = performance.now();
    requestAnimationFrame(render);
  }

  function isBusy() {
    return (
      snowEnabled ||
      snowAlpha > 0.01 ||
      auroraEnabled ||
      auroraAlpha > 0.01 ||
      plow.active ||
      plow.sweepLeft > 0 ||
      scrapingFloor ||
      balls.length > 0 ||
      trees.length > 0 ||
      ghosts.length > 0 ||
      snowClods.length > 0 ||
      sparks.length > 0
    );
  }

  // One step of the whole scene, without drawing anything
  let simTime = 0;
  function simulate(dt) {
    simTime += dt;
    wind += ((reduceMotion ? 0 : targetWind) - wind) * Math.min(1, dt * 3);
    const targetAurora = auroraEnabled ? 1 : 0;
    auroraAlpha += (targetAurora - auroraAlpha) * Math.min(1, dt * 3.5);
    const targetSnow = snowEnabled ? 1 : 0;
    snowAlpha += (targetSnow - snowAlpha) * Math.min(1, dt * 3.5);

    updatePhysics(dt);
    updateTrees(dt);

    if (snowAlpha > 0.01) {
      for (const f of flakes) {
        f.y += f.vy * dt;
        f.x +=
          (f.vx + wind * (0.4 + f.depth * 0.8) + (reduceMotion ? 0 : Math.sin(simTime * f.freq + f.phase) * f.amp)) * dt;

        // Build snow up on dock floor and bottom of the screen only where flakes land
        const overBox = f.x >= dockLeft && f.x <= dockLeft + dockW;
        const landed = overBox
          ? f.y < boxBottom && f.y >= getSnowSurfaceY(f.x, boxTop)
          : false;
        if (landed || f.y >= getBottomSnowSurfaceY(f.x)) {
          // Flakes that drift into the side of the box, or land while the plow works, just melt
          const melts = plow.active || !snowEnabled ||
            (landed && f.y > boxTop + getDockCornerDrop(f.x - dockLeft) + 4);
          if (!melts) {
            depositSnowAt(f.x, Math.max(7, f.r * 4.2), 0.55 + f.r * 0.35, landed ? boxTop : bgH);
          }
          f.y = -6;
          f.x = Math.random() * bgW;
        }

        if (f.y > bgH + 6) {
          f.y = -6;
          f.x = Math.random() * bgW;
        }
        if (f.x > bgW + 8) f.x = -8;
        if (f.x < -8) f.x = bgW + 8;
      }
    }

    if (isBusy()) idleLeft = 4;
    else idleLeft -= dt;
  }

  // Move the scene forward by the real time that passed, in small stable steps. This keeps the
  // speed right on slow displays and catches up after the tab was in the background.
  const MAX_CATCH_UP = 300; // seconds
  function advanceTo(now) {
    let left = Math.max(0, Math.min(MAX_CATCH_UP, (now - lastTime) / 1000));
    lastTime = now;
    const started = performance.now();
    while (left > 0) {
      const dt = left > 0.034 ? 1 / 60 : left;
      simulate(dt);
      left -= dt;
      if (performance.now() - started > 400) break; // never block the page for long
    }
  }

  // Browsers stop drawing hidden tabs, so a timer keeps the snow and the ghosts going there
  let backgroundTimer = null;
  function syncBackgroundTimer() {
    clearInterval(backgroundTimer);
    backgroundTimer = null;
    if (!document.hidden) return;
    releaseGrabbed();
    backgroundTimer = setInterval(() => {
      if (loopRunning) advanceTo(performance.now());
    }, 1000);
  }
  document.addEventListener("visibilitychange", syncBackgroundTimer);

  // The chat box can also move without changing size (e.g. when a scrollbar appears), which no
  // resize event reports, so compare its position a few times a second
  let boxPosKey = "";
  let nextBoxCheck = 0;
  function followChatBox(now) {
    if (now < nextBoxCheck) return;
    nextBoxCheck = now + 250;
    const box = findChatBox();
    if (!box) return;
    const a = box.getBoundingClientRect();
    const b = bgCanvas.getBoundingClientRect();
    const key = Math.round(a.left - b.left) + "," + Math.round(a.top - b.top);
    if (key === boxPosKey) return;
    boxPosKey = key;
    layout();
  }

  function render(now) {
    followChatBox(now);
    advanceTo(Math.max(now, lastTime));
    const timeSec = now / 1000;

    bgCtx.clearRect(0, 0, bgW, bgH);
    dockCtx.clearRect(0, 0, dockW, dockH);

    drawAurora(reduceMotion ? 0 : timeSec);

    if (snowAlpha > 0.01) {
      for (const f of flakes) {
        if (f.depth < FRONT_DEPTH) drawFlake(f);
      }
    }

    drawSnowbank();
    for (const t of trees) drawTree(t, timeSec);
    drawBottomSnowbank();
    drawSparkles(timeSec);
    drawContactShadows();

    const ordered = [...balls].sort((a, b) => b.y - a.y);
    for (const b of ordered) {
      drawBallAndFeatures(b, timeSec);
    }

    for (const c of snowClods) {
      bgCtx.fillStyle = c.shade;
      bgCtx.beginPath();
      bgCtx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    drawSnowplow(timeSec);
    drawGhosts(timeSec);

    // Nearest flakes pass in front of the scene
    if (snowAlpha > 0.01) {
      for (const f of flakes) {
        if (f.depth >= FRONT_DEPTH) drawFlake(f);
      }
    }

    for (const s of sparks) {
      const a = Math.max(0, Math.min(1, s.life / s.maxLife));
      bgCtx.fillStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
      bgCtx.beginPath();
      bgCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    if (idleLeft > 0) {
      requestAnimationFrame(render);
    } else {
      loopRunning = false;
    }
  }

  // Switching off stops the snowfall and sends ghosts home; snow already on the ground stays
  // (the plow clears it) and anything in the air finishes falling
  function setSnow(on) {
    snowEnabled = on;
    if (!on) {
      for (const g of ghosts) {
        if (g.phase !== "leave") ghostLeave(g);
      }
    }
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-label", on ? "Turn snow off" : "Turn snow on");
      toggleBtn.setAttribute("aria-pressed", String(on));
    }
    wake();
  }

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => setSnow(!snowEnabled));
  }

  if (auroraBtn) {
    auroraBtn.addEventListener("click", () => {
      auroraEnabled = !auroraEnabled;
      auroraBtn.setAttribute("aria-pressed", String(auroraEnabled));
      wake();
    });
  }

  if (snowplowBtn) {
    snowplowBtn.addEventListener("click", startSnowplow);
  }

  if (treeBtn) {
    treeBtn.addEventListener("click", addTree);
  }

  const chatInput = document.querySelector('[data-testid="chat-input"]');
  if (chatInput) {
    const placeholderText =
      chatInput.getAttribute("data-placeholder") || "How can I help you today?";
    const syncPlaceholder = () => {
      const empty = (chatInput.textContent || "").trim().length === 0;
      chatInput.setAttribute("data-doc-empty", String(empty));
      if (empty) {
        chatInput.setAttribute("data-doc-placeholder", "true");
        chatInput.setAttribute("data-placeholder", placeholderText);
      } else {
        chatInput.removeAttribute("data-doc-placeholder");
        chatInput.removeAttribute("data-placeholder");
      }
    };
    chatInput.addEventListener("input", syncPlaceholder);
    chatInput.addEventListener("keyup", syncPlaceholder);
    syncPlaceholder();
  }

  const ghosts = [];
  // Narrow screens have room for fewer ghosts at a time
  function maxGhosts() {
    const room = dockW + (isBottomRoomy() ? bgW : 0);
    return Math.max(2, Math.min(6, Math.floor(room / 105)));
  }

  // Ghosts take turns wearing a Santa suit and an elf suit
  const GHOST_OUTFITS = [
    { main: "#d63a3a", dark: "#a82430", trim: "#ffffff", belt: "#26262b", tip: "#ffffff" },
    { main: "#2f9358", dark: "#1d6b42", trim: "#e5484d", belt: "#7a3f22", tip: "#ffd166" }
  ];
  let nextOutfit = 0;

  // Ghosts only build on the bottom floor when a snowman fits between it and the chat box
  function isBottomRoomy() {
    return bgH - boxBottom > 130;
  }

  // A job is one snowman being built. Several ghosts can share it, each making a different ball.
  const JOB_FIELDS = {
    targetX: "targetX",
    onBottom: "onBottom",
    tiers: "tiers",
    rBase: "rBase",
    style: "style",
    baseBall: "base",
    midBall: "mid"
  };
  function attachJob(g, job) {
    g.job = job;
    for (const [name, key] of Object.entries(JOB_FIELDS)) {
      Object.defineProperty(g, name, {
        configurable: true,
        get: () => g.job[key],
        set: (v) => {
          g.job[key] = v;
        }
      });
    }
  }

  // Bring a job up to date with the scene: balls may have been moved, stacked or smashed by hand
  function syncJob(job) {
    const alive = (b) => b && balls.indexOf(b) !== -1;
    if (!alive(job.base) || job.base.stackBelow) job.base = null;
    job.mid = null;
    job.top = null;
    if (!job.base) return;
    const second = alive(job.base.stackAbove) ? job.base.stackAbove : null;
    if (job.tiers === 3) {
      job.mid = second;
      job.top = second && alive(second.stackAbove) ? second.stackAbove : null;
    } else {
      job.top = second;
    }
    if (!job.base.grabbed) {
      job.targetX = job.base.x;
      job.onBottom = !isOverDockSurface(job.base.x, job.base.y);
    }
  }

  function jobStages(job) {
    return job.tiers === 3 ? ["base", "mid", "top"] : ["base", "top"];
  }

  function stageWorker(job, stage, self) {
    return ghosts.find(
      (o) => o !== self && o.job === job && o.phase !== "leave" && o.stage === stage
    );
  }

  // The next ball that has to go on (null when the snowman is finished)
  function neededStage(job) {
    return jobStages(job).find((st) => !job[st]) || null;
  }

  // The next ball nobody is working on yet
  function openStage(job, self) {
    return jobStages(job).find((st) => !job[st] && !stageWorker(job, st, self)) || null;
  }

  function startStage(g, stage) {
    g.stage = stage;
    g.stageAge = 0;
    g.targetR = ghostTargetR(g);
    g.phase = "wait_snow";
    g.t = 0;
  }

  // After finishing a ball: do the next one, help another ghost, or go home
  function nextTask(g) {
    ghostDrop(g);
    syncJob(g.job);
    let stage = openStage(g.job, g);
    if (!stage) {
      for (const o of ghosts) {
        if (o === g || o.phase === "leave" || o.job === g.job) continue;
        syncJob(o.job);
        stage = openStage(o.job, g);
        if (stage) {
          attachJob(g, o.job);
          break;
        }
      }
    }
    if (stage) startStage(g, stage);
    else ghostLeave(g);
  }

  function ghostParent(g) {
    if (g.stage === "base") return null;
    return g.stage === "top" && g.job.tiers === 3 ? g.job.mid : g.job.base;
  }

  // Largest ball the current part can carry without making the snowman top-heavy
  function ghostMaxR(g) {
    if (g.stage === "base") return 34;
    const parent = ghostParent(g);
    if (!parent) return g.rBase * (g.stage === "mid" ? 0.9 : 0.62);
    let max = parent.r * 0.93;
    if (g.stage === "top" && g.job.tiers === 3 && g.job.base) {
      const spare = 1.34 * g.job.base.r ** 2 - parent.r ** 2;
      max = Math.min(max, Math.sqrt(Math.max(16, spare)));
    }
    return max;
  }

  function ghostTargetR(g) {
    const base = g.job.base ? Math.max(g.rBase, g.job.base.r) : g.rBase;
    const want = base * (g.stage === "base" ? 1 : g.stage === "mid" ? 0.74 : 0.54);
    return Math.min(want, ghostMaxR(g) * 0.95);
  }

  // Shave a slightly oversized ball down to fit; the shavings fall back onto the floor
  function trimBall(b, maxR) {
    if (b.r <= maxR) return;
    depositSnowArea(b.x, 20, Math.PI * (b.r * b.r - maxR * maxR), b.y);
    emitSparks(b.x, b.y, 0, -30, 8);
    b.r = maxR;
  }

  function claimLoose(g, ball) {
    g.targetR = ghostTargetR(g);
    ball._claimedByGhost = g;
    g.claimBall = ball;
    g.phase = "pick_loose";
    g.t = 0;
  }

  // While holding a ball that is still too small: swap it for a better one lying around
  function useBetterBall(g, dt) {
    g.lookT = (g.lookT || 0) - dt;
    if (g.lookT > 0) return false;
    g.lookT = 0.25;
    const held = g.activeBall;
    if (!held || held.r >= g.targetR * 0.95) return false;
    const better = findLooseBallForGhost(g, held.r * 1.15);
    if (!better) return false;
    held.noStack = true;
    ghostDrop(g);
    claimLoose(g, better);
    return true;
  }

  // A ball too big for the body but bigger than the base becomes the new base;
  // the old base is then free to be used as the next ball up
  function adoptBiggerBase(job) {
    if (!job.base || job.base.grabbed || job.base.stackAbove) return;
    for (const b of balls) {
      if (b.r > job.base.r * 1.05 && isLooseBall(b, null)) {
        job.base.style = null;
        job.base = b;
        b.style = job.style;
        job.targetX = b.x;
        job.onBottom = !isOverDockSurface(b.x, b.y);
        emitSparks(b.x, b.y - b.r, 0, -30, 6);
        return;
      }
    }
  }

  // Keep a ghost's rolling target on the floor it is working on
  function clampRollGoal(g) {
    const minX = g.rollFloorBottom ? 24 : dockLeft + 18;
    const maxX = g.rollFloorBottom ? bgW - 24 : dockLeft + dockW - 18;
    g.rollGoalX = Math.max(minX, Math.min(maxX, g.rollGoalX));
  }

  function ghostDrop(g) {
    if (g.activeBall) {
      g.activeBall.byHand = false;
      g.activeBall.grabbed = false;
      g.activeBall.ghostHeld = false;
      g.activeBall = null;
    }
    if (g.claimBall) {
      g.claimBall._claimedByGhost = null;
      g.claimBall = null;
    }
  }

  function ghostLeave(g) {
    ghostDrop(g);
    g.phase = "leave";
    g.t = 0;
  }

  // Every ghost cruises at its own height, so ghosts crossing the scene pass over each other
  function cruiseHeight(g) {
    const room = g.y > boxBottom && isBottomRoomy() ? bgH - boxBottom : boxTop;
    return Math.min(78 + g.lane * 34, Math.max(90, room - 60 + g.lane * 4));
  }

  // Altitude above the destination: full height when far away, gliding down on approach
  function glideOffset(g, dx) {
    return Math.min(cruiseHeight(g), Math.max(0, Math.abs(dx) - 4) * 0.9);
  }

  function ghostWorkGap(onBottom) {
    return onBottom ? 95 : Math.min(95, dockW / 5);
  }

  // Things on a floor that a ghost has to stay clear of: other ghosts at work and finished balls
  function ghostObstacles(self, onBottom) {
    const list = [];
    // The longer a ghost has been waiting for a spot, the closer it will work to others
    const patience = self ? Math.max(0.35, 1 - (self.waited || 0) / 9) : 1;
    const gap = ghostWorkGap(onBottom) * patience;
    for (const o of ghosts) {
      if (o === self || o.phase === "leave") continue;
      const b = o.activeBall;
      if (o.phase === "roll_snow" && b && o.rollFloorBottom === onBottom) {
        list.push({ x: b.x, reach: gap, ghost: o, r: b.r });
      }
      const heading =
        o.phase === "seek_snow" || o.phase === "carry_to_snow"
          ? { x: o.rollGoalX, onBottom: o.rollFloorBottom }
          : o.phase === "pick_loose" && o.claimBall
            ? { x: o.claimBall.x, onBottom: !isOverDockSurface(o.claimBall.x, o.claimBall.y) }
            : o.phase === "carry_home"
              ? { x: o.targetX, onBottom: o.onBottom }
              : null;
      if (heading && heading.onBottom === onBottom) {
        list.push({ x: heading.x, reach: gap, ghost: o, incoming: true, r: 6 });
      }
    }
    for (const b of balls) {
      if (b.ghostHeld || b.stackBelow) continue;
      if (!isOverDockSurface(b.x, b.y) !== onBottom) continue;
      const inUse = b.stackAbove || ghosts.some((o) => o.phase !== "leave" && o.job.base === b);
      if (inUse) list.push({ x: b.x, reach: b.r + 8 + 20 * patience, r: b.r });
    }
    return list;
  }

  // Someone is working on the landing spot: stay up in the air until it is free
  function mustHold(g, x, onBottom) {
    if (g.t > 6) return false;
    return ghosts.some(
      (o) =>
        o !== g &&
        o.phase === "roll_snow" &&
        o.activeBall &&
        o.rollFloorBottom === onBottom &&
        Math.abs(o.activeBall.x - x) < 62
    );
  }

  // Fly toward a point with a speed limit, holding high above it while it is occupied
  function flyGhost(g, destX, destY, hold, dt) {
    const dx = destX - g.x;
    const lift = hold ? cruiseHeight(g) : glideOffset(g, dx);
    const dy = destY - lift - g.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.01) {
      const step = Math.min(dist * Math.min(1, dt * 7), 380 * dt);
      g.x += (dx / dist) * step;
      g.y += (dy / dist) * step;
    }
    if (Math.abs(dx) > 3) g.dir = dx > 0 ? 1 : -1;
    return hold ? Infinity : Math.hypot(destX - g.x, destY - g.y);
  }

  // The ghost trails its ball and eases around it instead of snapping from side to side
  function followBall(g, b, back, up, dt) {
    const ease = Math.min(1, dt * 11);
    g.x += (b.x - g.dir * back - g.x) * ease;
    g.y += (b.y - up - g.y) * Math.min(1, dt * 18);
  }

  // How much snow a ball would gather around a column: the patch counts, not one tall peak
  function patchDepth(arr, len, i) {
    let total = 0;
    for (let k = -12; k <= 12; k += 2) {
      const j = i + k;
      if (j >= 0 && j < len) total += Math.max(0, arr[j] - MIN_ROLL_SNOW);
    }
    return total / 13;
  }

  function findSnowiestSpot(preferBottom, self) {
    const useBottom = isBottomRoomy();
    if (!useBottom) preferBottom = false;
    const dockBlocks = ghostObstacles(self, false);
    const bottomBlocks = useBottom ? ghostObstacles(self, true) : [];
    // Prefer good snow close by over slightly deeper snow far away
    const nearness = (x) => (self ? 1 / (1 + Math.abs(self.x - x) / 260) : 1);
    const isBlocked = (list, x) => list.some((o) => Math.abs(o.x - x) < o.reach);

    let bestDockX = dockLeft + dockW * 0.5;
    let bestDockH = 0;
    let bestDockPatch = 0;
    for (let i = 2; i < cols - 2; i++) {
      const cx = dockLeft + i * STEP;
      if (heights[i] < 2.2) continue;
      const patch = patchDepth(heights, cols, i) * nearness(cx);
      if (patch > bestDockPatch && !isBlocked(dockBlocks, cx)) {
        bestDockPatch = patch;
        bestDockH = heights[i];
        bestDockX = cx;
      }
    }

    let bestBotX = bgW * 0.5;
    let bestBotH = 0;
    let bestBotPatch = 0;
    for (let i = 4; useBottom && i < bottomCols - 4; i++) {
      const cx = i * STEP;
      if (bottomHeights[i] < 2.2) continue;
      const patch = patchDepth(bottomHeights, bottomCols, i) * nearness(cx);
      if (patch > bestBotPatch && !isBlocked(bottomBlocks, cx)) {
        bestBotPatch = patch;
        bestBotH = bottomHeights[i];
        bestBotX = cx;
      }
    }

    if (preferBottom) {
      if (bestBotH >= 2.2) return { onBottom: true, x: bestBotX, h: bestBotH };
      if (bestDockH >= 2.2) return { onBottom: false, x: bestDockX, h: bestDockH };
    } else {
      if (bestDockH >= 2.2) return { onBottom: false, x: bestDockX, h: bestDockH };
      if (bestBotH >= 2.2) return { onBottom: true, x: bestBotX, h: bestBotH };
    }
    return { onBottom: preferBottom, x: preferBottom ? bestBotX : bestDockX, h: Math.max(bestDockH, bestBotH) };
  }

  function pickFreeTargetX(onBottom) {
    const minX = onBottom ? 75 : dockLeft + 44;
    const maxX = onBottom
      ? Math.max(120, bgW - 75)
      : Math.max(dockLeft + 88, dockLeft + dockW - 44);
    let bestX = minX + Math.random() * Math.max(40, maxX - minX);
    let bestDist = -1;
    for (let attempt = 0; attempt < 16; attempt++) {
      const cand = minX + Math.random() * Math.max(40, maxX - minX);
      let nearest = 9999;
      for (const other of ghosts) {
        if (other.onBottom === onBottom) {
          nearest = Math.min(nearest, Math.abs(other.targetX - cand));
        }
      }
      for (const t of trees) {
        if (t.y === null && t.onDock !== onBottom) nearest = Math.min(nearest, Math.abs(t.x - cand));
      }
      // Also avoid already-built snowmen so ghosts never build on top of or destroy existing snowmen
      for (const b of balls) {
        if (!b.stackBelow && !b.stackAbove) continue;
        const bOnBottom = !isOverDockSurface(b.x, b.y + b.r);
        if (bOnBottom === onBottom) {
          nearest = Math.min(nearest, Math.abs(b.x - cand));
        }
      }
      if (nearest > bestDist) {
        bestDist = nearest;
        bestX = cand;
      }
    }
    return bestX;
  }

  // A resting ball that nobody holds, claims or has built into a snowman
  function isLooseBall(b, self) {
    return !(
      b.grabbed ||
      b.ghostHeld ||
      b.tumble ||
      b.stackBelow ||
      b.stackAbove ||
      (b._claimedByGhost && b._claimedByGhost !== self) ||
      Math.hypot(b.vx, b.vy) > 80 ||
      ghosts.some((o) => o.phase !== "leave" && o.job.base === b)
    );
  }

  // Best available ball for the part a ghost is making: big ones first, then the nearest
  function findLooseBallForGhost(g, minR = 0) {
    const maxR = g.stage === "base" ? 34.5 : ghostMaxR(g) * 1.13;
    let best = null;
    let bestScore = -Infinity;
    for (const b of balls) {
      if (b.r < minR || b.r > maxR || b === g.job.base || !isLooseBall(b, g)) continue;
      const score = Math.min(b.r, g.stage === "base" ? 34 : g.targetR * 1.3) -
        Math.hypot(b.x - g.x, b.y - g.y) / 60;
      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  // Snowman designs, handed out in turn so sizes and looks stay mixed
  const SNOWMAN_DESIGNS = [
    { r: 28, tiers: 3, lights: true, hat: "top" },
    { r: 14, tiers: 2, hat: "santa" },
    { r: 19, tiers: 3, clothes: "coat", hat: "santa" },
    { r: 26, tiers: 2, clothes: "sweater", lights: true, hat: "top" },
    { r: 15, tiers: 3, hat: "top" },
    { r: 29, tiers: 3, clothes: "coat", lights: true, hat: "santa" },
    { r: 20, tiers: 2, clothes: "sweater", hat: "santa" },
    { r: 27, tiers: 3, clothes: "sweater", hat: "top" }
  ];
  const CLOTHES_COLORS = [
    { main: "#cf3b3b", dark: "#9c2230", trim: "#ffffff" },
    { main: "#2f8f58", dark: "#1c643e", trim: "#fff1d0" },
    { main: "#3a6fc4", dark: "#274c90", trim: "#ffffff" },
    { main: "#8a4fb5", dark: "#61348a", trim: "#ffe2a8" }
  ];
  let nextDesign = Math.floor(Math.random() * SNOWMAN_DESIGNS.length);
  let nextColor = Math.floor(Math.random() * CLOTHES_COLORS.length);

  function makeSnowmanStyle(design) {
    return {
      clothes: design.clothes || null,
      lights: !!design.lights,
      hat: design.hat,
      colors: CLOTHES_COLORS[nextColor++ % CLOTHES_COLORS.length]
    };
  }

  // Snowmen stacked by hand get a look too; only big ones can have lights
  function snowmanStyle(base) {
    if (!base.style) {
      const roll = Math.random();
      base.style = makeSnowmanStyle({
        clothes: roll < 0.35 ? "coat" : roll < 0.6 ? "sweater" : null,
        lights: base.r >= 22 && Math.random() < 0.6,
        hat: Math.random() < 0.5 ? "top" : "santa"
      });
    }
    return base.style;
  }

  function spawnGhostBuilder() {
    if (ghosts.length >= maxGhosts()) return;
    const onBottom = isBottomRoomy() && Math.random() < 0.38;
    const targetX = pickFreeTargetX(onBottom);
    const design = SNOWMAN_DESIGNS[nextDesign++ % SNOWMAN_DESIGNS.length];
    const tiers = design.tiers;
    const rBase = design.r + (Math.random() - 0.5) * 2;
    const spot = findSnowiestSpot(onBottom, null);
    let lane = 0;
    while (ghosts.some((o) => o.lane === lane)) lane++;

    const g = {
      lane,
      x: bgW - 45 - lane * 38,
      y: 40 + Math.random() * 12,
      outfit: GHOST_OUTFITS[nextOutfit++ % GHOST_OUTFITS.length],
      hatSway: 0,
      stage: "base",
      phase: spot.h >= 2.2 ? "seek_snow" : "fly_in",
      t: 0,
      alpha: 0,
      dir: -1,
      rollFloorBottom: spot.h >= 2.2 ? spot.onBottom : onBottom,
      rollGoalX: spot.h >= 2.2 ? spot.x : targetX,
      activeBall: null,
      claimBall: null,
      targetR: rBase
    };
    attachJob(g, {
      targetX,
      onBottom,
      tiers,
      rBase,
      style: makeSnowmanStyle(design),
      base: null,
      mid: null,
      top: null
    });

    const loose = findLooseBallForGhost(g);
    if (loose) claimLoose(g, loose);
    ghosts.push(g);
    setButtonBusy(ghostBtn, ghosts.length >= maxGhosts());
    wake();
  }

  function updateGhosts(dt) {
    for (let i = ghosts.length - 1; i >= 0; i--) {
      const g = ghosts[i];
      g.t += dt;
      g.stageAge = (g.stageAge || 0) + dt;
      // The hat tip trails behind the direction of travel
      if (g.phase !== "carry_home") g.waiting = false;
      g.waited =
        g.phase === "wait_snow" || g.phase === "scout"
          ? (g.waited || 0) + dt
          : Math.max(0, (g.waited || 0) - (g.phase === "roll_snow" ? dt : 0));
      g.hatSway += (-(g.dir || 1) - g.hatSway) * Math.min(1, dt * 7);

      if (plow.active && g.phase !== "leave") {
        ghostLeave(g);
      }
      if (g.phase !== "leave") {
        syncJob(g.job);
        adoptBiggerBase(g.job);
        // Someone else already added this part: move on to whatever is still open
        if (g.job[g.stage]) nextTask(g);
      }

      clampRollGoal(g);
      const homeSurfY = g.onBottom
        ? getBottomSnowSurfaceY(g.targetX)
        : getSnowSurfaceY(g.targetX, dockTop + dockFlatBottom);

      if (g.phase === "fly_in") {
        const dur = 0.45;
        const p = Math.min(1, g.t / dur);
        g.alpha = Math.min(0.92, p * 2.4);
        flyGhost(g, g.targetX, homeSurfY - 14, true, dt);
        const loose = findLooseBallForGhost(g);
        if (loose) {
          claimLoose(g, loose);
        } else if (p >= 1) {
          g.phase = "wait_snow";
          g.t = 0;
        }
      } else if (g.phase === "pick_loose") {
        g.alpha = Math.min(0.92, g.alpha + dt * 3);
        const target = g.claimBall;
        if (
          !target ||
          balls.indexOf(target) === -1 ||
          target.grabbed ||
          target.stackBelow ||
          target.stackAbove
        ) {
          if (target) target._claimedByGhost = null;
          g.claimBall = null;
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }
        const hold = mustHold(g, target.x, !isOverDockSurface(target.x, target.y));
        if (flyGhost(g, target.x, target.y - 12, hold, dt) < 14) {
          target._claimedByGhost = null;
          g.claimBall = null;
          target.grabbed = true;
          target.ghostHeld = true;
          g.activeBall = target;
          g.rollFloorBottom = !isOverDockSurface(target.x, target.y + target.r);
          g.rollGoalX = target.x;
          trimBall(target, ghostMaxR(g));
          // A big enough ball makes a fine base right where it is
          if (
            g.stage === "base" &&
            target.r >= g.targetR * 0.9 &&
            (g.rollFloorBottom
              ? target.x > 45 && target.x < bgW - 45 && isBottomRoomy()
              : target.x > dockLeft + 34 && target.x < dockLeft + dockW - 34)
          ) {
            target.grabbed = false;
            target.ghostHeld = false;
            g.activeBall = null;
            g.job.base = target;
            target.style = g.style;
            emitSparks(target.x, target.y + target.r, 0, -30, 6);
            nextTask(g);
            continue;
          }
          g.phase = target.r >= g.targetR * 0.9 ? "carry_home" : "carry_to_snow";
          g.t = 0;
        }
      } else if (g.phase === "wait_snow") {
        // Check for existing loose snowballs first before rolling a new one
        const loose = findLooseBallForGhost(g);
        if (loose) {
          g.targetR = ghostTargetR(g);
          claimLoose(g, loose);
          continue;
        }
        // Hover at home position until there is snow on the floor to roll
        flyGhost(g, g.targetX, homeSurfY - 14, true, dt);
        const spot = findSnowiestSpot(g.onBottom, g);
        if (spot.h >= 2.2) {
          g.rollFloorBottom = spot.onBottom;
          g.rollGoalX = spot.x;
          g.targetR = ghostTargetR(g);
          g.phase = "seek_snow";
          g.t = 0;
        }
      } else if (g.phase === "seek_snow") {
        const loose = findLooseBallForGhost(g);
        if (loose) {
          claimLoose(g, loose);
          continue;
        }
        // Fly directly over to the snowy area on the floor before starting to roll
        g.alpha = Math.min(0.92, g.alpha + dt * 3);
        const spotSurfY = g.rollFloorBottom
          ? getBottomSnowSurfaceY(g.rollGoalX)
          : getSnowSurfaceY(g.rollGoalX, dockTop + dockFlatBottom);
        const hold = mustHold(g, g.rollGoalX, g.rollFloorBottom);
        if (hold && g.t > 1.2) {
          // Taken by someone else: choose another area
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }
        if (flyGhost(g, g.rollGoalX, spotSurfY - 18, hold, dt) < 14) {
          const b = createBall(g.rollGoalX, spotSurfY - 5.5, 5.5);
          b.grabbed = true;
          b.ghostHeld = true;
          g.activeBall = b;
          g.phase = "roll_snow";
          g.t = 0;
          emitSparks(g.rollGoalX, spotSurfY, 0, -22, 4);
        }
      } else if (g.phase === "scout") {
        // Rise with the ball, look left and right, then head for the snowiest area on either floor
        if (useBetterBall(g, dt)) continue;
        const b = g.activeBall;
        if (!b || balls.indexOf(b) === -1) {
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }
        // Nearly full size is good enough, and after a long search a smaller ball will do too
        const enough = Math.max(0.55, 0.88 - Math.max(0, (g.stageAge || 0) - 12) * 0.02);
        if (b.r >= g.targetR * enough) {
          g.phase = "carry_home";
          g.t = 0;
          continue;
        }
        const hoverY = ballRestY(b.x, b.r, !g.rollFloorBottom) - cruiseHeight(g);
        b.y += (hoverY - b.y) * Math.min(1, dt * 6);
        g.dir = Math.sin(g.t * 9) >= 0 ? 1 : -1;
        g.x += (b.x - g.x) * Math.min(1, dt * 8);
        g.y += (b.y - b.r - 8 - g.y) * Math.min(1, dt * 14);
        if (g.t > 0.55) {
          const spot = findSnowiestSpot(g.rollFloorBottom, g);
          // Keeps hovering here until some snow has settled
          if (spot.h >= 2.2) {
            g.rollFloorBottom = spot.onBottom;
            g.rollGoalX = spot.x;
            g.phase = "carry_to_snow";
            g.t = 0;
          }
        }
      } else if (g.phase === "carry_to_snow") {
        // Carry the ball through the air to the next snowy spot, which may be on the other floor
        if (useBetterBall(g, dt)) continue;
        const b = g.activeBall;
        if (!b || balls.indexOf(b) === -1) {
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }
        const dx = g.rollGoalX - b.x;
        // Stay airborne on the way and come down close to the landing spot
        const hold = mustHold(g, g.rollGoalX, g.rollFloorBottom);
        if (hold && g.t > 1.2) {
          g.phase = "scout";
          g.t = 0;
          continue;
        }
        const glide = hold ? cruiseHeight(g) : glideOffset(g, dx);
        const dy = ballRestY(g.rollGoalX, b.r, !g.rollFloorBottom) - glide - b.y;
        const dist = Math.hypot(dx, dy);
        const step = Math.min(dist, 300 * dt);
        if (dist > 0.01) {
          b.x += (dx / dist) * step;
          b.y += (dy / dist) * step;
        }
        if (Math.abs(dx) > 2) g.dir = dx > 0 ? 1 : -1;
        followBall(g, b, 12, 16, dt);
        if (!hold && Math.abs(dx) < 2 && dist - step < 1) {
          g.phase = "roll_snow";
          g.t = 0;
        }
      } else if (g.phase === "roll_snow") {
        if (useBetterBall(g, dt)) continue;
        const b = g.activeBall;
        if (!b || balls.indexOf(b) === -1) {
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }

        // Bare floor: the ball has stopped gathering snow, so fly up and look for a better area
        const ballArea = Math.PI * b.r * b.r;
        if (g.t <= dt * 1.5) {
          g.gainT = 0;
          g.gainArea = ballArea;
          g.turnedAt = -1;
        }
        g.gainT += dt;
        if (g.gainT >= 0.4) {
          if (ballArea - g.gainArea < 40 * g.gainT) {
            g.phase = "scout";
            g.t = 0;
            continue;
          }
          g.gainT = 0;
          g.gainArea = ballArea;
        }

        // Boxed in for too long: carry the ball to a clear spot and try there
        if (g.t > 10) {
          g.rollGoalX = pickFreeTargetX(g.rollFloorBottom);
          g.phase = "carry_to_snow";
          g.t = 0;
          continue;
        }

        // Roll across the snowy floor, steering toward snowiest areas until targetR is reached
        const minX = g.rollFloorBottom ? 24 : dockLeft + 18;
        const maxX = g.rollFloorBottom ? bgW - 24 : dockLeft + dockW - 18;
        if (Math.abs(g.rollGoalX - b.x) < 12) {
          const spot = findSnowiestSpot(g.rollFloorBottom, g);
          if (spot.h >= 2.0 && spot.onBottom === g.rollFloorBottom) {
            // Something stands between here and there: fly over it instead of pushing through
            const lo = Math.min(b.x, spot.x);
            const hi = Math.max(b.x, spot.x);
            if (ghostObstacles(g, g.rollFloorBottom).some((o) => o.x > lo && o.x < hi)) {
              g.rollGoalX = spot.x;
              g.phase = "carry_to_snow";
              g.t = 0;
              continue;
            }
            g.rollGoalX = Math.max(minX, Math.min(maxX, spot.x + (Math.random() - 0.5) * 40));
          } else {
            g.rollGoalX = b.x;
          }
        }

        // Look ahead: turn back before touching anyone, or lift off when both ways are blocked
        const heading = Math.sign(g.rollGoalX - b.x) || g.dir;
        let ahead = false;
        let behind = false;
        for (const o of ghostObstacles(g, g.rollFloorBottom)) {
          const d = o.x - b.x;
          if (o.incoming) continue; // they hold in the air until this spot is free
          const clear = b.r + o.r + (o.ghost ? 40 : 6);
          if (Math.abs(d) > clear) continue;
          if (Math.sign(d) === heading) ahead = true;
          else behind = true;
        }
        if (ahead) {
          const back = b.x - heading * 95;
          const roomBehind = back > minX && back < maxX;
          if (behind || !roomBehind || g.t < (g.turnedAt || 0) + 0.8) {
            g.phase = "scout";
            g.t = 0;
            g.turnedAt = 0;
            continue;
          }
          g.rollGoalX = back;
          g.turnedAt = g.t;
        }

        const dir = Math.sign(g.rollGoalX - b.x);
        const speed = 135;
        const prevX = b.x;
        if (Math.abs(g.rollGoalX - b.x) >= 2) {
          b.x = Math.max(minX, Math.min(maxX, b.x + dir * speed * dt));
          g.dir = dir;
        }
        b.y = ballRestY(b.x, b.r, !g.rollFloorBottom);
        const dist = Math.abs(b.x - prevX);
        if (dist > 0.2) {
          rollAndGrowBall(b, dist, g.dir);
          b.r = Math.min(b.r, ghostMaxR(g));
          b.y = ballRestY(b.x, b.r, !g.rollFloorBottom);
        }

        // If rolling ball hits another snowball on the floor:
        // absorb loose snowball to grow bigger, or bounce/head in the opposite direction if obstacle/claimed
        for (let k = balls.length - 1; k >= 0; k--) {
          const other = balls[k];
          if (other === b) continue;
          if (Math.hypot(other.x - b.x, other.y - b.y) <= b.r + other.r + 3) {
            let inUseByGhost = false;
            for (const og of ghosts) {
              if (og.phase !== "leave" && og.job.base === other) {
                inUseByGhost = true;
                break;
              }
            }
            if (
              !inUseByGhost &&
              other !== g.baseBall &&
              other !== g.midBall &&
              !other.grabbed &&
              !other.ghostHeld &&
              !other.stackBelow &&
              !other.stackAbove &&
              !other._claimedByGhost &&
              Math.hypot(b.r, other.r) <= ghostMaxR(g)
            ) {
              // Merge/absorb the loose snowball on the floor to grow bigger!
              const combinedArea = Math.PI * b.r * b.r + Math.PI * other.r * other.r;
              b.r = Math.min(34, Math.sqrt(combinedArea / Math.PI));
              b.y = ballRestY(b.x, b.r, !g.rollFloorBottom);
              emitSparks(other.x, other.y, 0, -35, 8, 1.1);
              removeBall(other);
            } else {
              // Never destroy snowmen or in-use balls; reverse and head in the opposite direction
              const awayDir = b.x <= other.x ? -1 : 1;
              g.rollGoalX = Math.max(minX, Math.min(maxX, b.x + awayDir * 95));
              g.dir = awayDir;
              b.x = Math.max(minX, Math.min(maxX, b.x + awayDir * 6));
            }
          }
        }

        followBall(g, b, 14, 14, dt);

        if (b.r >= g.targetR) {
          g.phase = "carry_home";
          g.t = 0;
        }
      } else if (g.phase === "carry_home") {
        const b = g.activeBall;
        if (!b || balls.indexOf(b) === -1) {
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }

        // Balls go on in order. If the ghost making the part below is gone, take over that part
        const need = neededStage(g.job);
        if (need && need !== g.stage && !stageWorker(g.job, need, g)) {
          g.stage = need;
          g.targetR = ghostTargetR(g);
          trimBall(b, ghostMaxR(g));
          if (b.r < g.targetR * 0.8 && (g.stageAge || 0) < 30) {
            g.phase = "scout";
            g.t = 0;
            continue;
          }
        }
        const parent = ghostParent(g);
        const waiting = need !== g.stage || (parent && parent.grabbed);

        let destX = g.targetX;
        let destY = homeSurfY - b.r;
        if (parent && !waiting) {
          trimBall(b, ghostMaxR(g));
          destX = parent.x;
          destY = parent.y - (parent.r * 0.72 + b.r * 0.72);
        }

        // Check before placing: shave the ball until the whole snowman can carry it
        if (parent && !waiting) {
          const { chain } = getChainInfo(parent);
          let guard = 0;
          while (!stackHolds([...chain, b]) && b.r > 7 && guard++ < 60) trimBall(b, b.r * 0.96);
          if (!stackHolds([...chain, b])) {
            // No ball fits on this one: leave it standing and find something else to do
            ghostLeave(g);
            continue;
          }
          destY = parent.y - (parent.r * 0.72 + b.r * 0.72);
        }

        // A base needs a free spot; if a snowman or ball took it meanwhile, choose another
        if (!parent && !waiting) {
          g.spotT = (g.spotT || 0) - dt;
          if (g.spotT <= 0) {
            g.spotT = 0.5;
            const taken = (x) =>
              balls.some(
                (o) =>
                  o !== b &&
                  !o.grabbed &&
                  Math.abs(o.x - x) < o.r + b.r + 4 &&
                  isOverDockSurface(o.x, o.y) === !g.onBottom
              );
            if (taken(g.targetX)) {
              const spot = pickFreeTargetX(g.onBottom);
              if (!taken(spot)) g.targetX = spot;
              destX = g.targetX;
            }
          }
        }

        g.waiting = !!waiting;
        if (waiting) {
          // Hover beside the snowman so the ghost with the part below can get in
          const side = g.targetX > bgW - 130 ? -1 : g.targetX < 130 ? 1 : g.lane % 2 ? -1 : 1;
          destX += side * 92;
        }
        const dx = destX - b.x;
        const hold = waiting || mustHold(g, destX, g.onBottom);
        const dy = destY - (hold ? cruiseHeight(g) : glideOffset(g, dx)) - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 4 || hold) {
          const step = Math.min(dist, 300 * dt);
          if (dist > 0.5) {
            b.x += (dx / dist) * step;
            b.y += (dy / dist) * step;
          }
          if (Math.abs(dx) > 3) g.dir = dx > 0 ? 1 : -1;
        } else {
          g.waiting = false;
          b.byHand = false;
          b.x = destX;
          b.y = destY;
          b.grabbed = false;
          b.ghostHeld = false;
          g.activeBall = null;
          if (parent) {
            b.stackBelow = parent;
            parent.stackAbove = b;
            checkWeightStability();
          } else {
            g.job.base = b;
            b.style = g.style;
          }
          emitSparks(b.x, b.y, 0, -35, 7);
          nextTask(g);
          continue;
        }
        followBall(g, b, 12, 16, dt);
      } else if (g.phase === "leave") {
        const dur = 0.7;
        const p = Math.min(1, g.t / dur);
        g.y -= 95 * dt;
        g.x += Math.sin(g.t * 8) * 18 * dt;
        g.alpha = Math.max(0, 0.92 * (1 - p));
        if (p >= 1) {
          ghosts.splice(i, 1);
          setButtonBusy(ghostBtn, ghosts.length >= maxGhosts());
        }
      }
    }

    // Last resort when two ghosts still meet: the one in the air rises and drifts out of the way
    for (let i = 0; i < ghosts.length; i++) {
      for (let j = i + 1; j < ghosts.length; j++) {
        const a = ghosts[i];
        const b = ghosts[j];
        if (a.phase === "leave" || b.phase === "leave") continue;
        const reach =
          38 +
          (a.activeBall ? a.activeBall.r * 0.7 : 0) +
          (b.activeBall ? b.activeBall.r * 0.7 : 0);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= reach) continue;
        const aGround = a.phase === "roll_snow";
        const bGround = b.phase === "roll_snow";
        if (aGround && bGround) continue; // handled by turning back while rolling
        // Ghosts with something to deliver have right of way over waiting ones
        const rank = (g) =>
          (g.phase !== "carry_home" ? 100 : g.waiting ? 200 : 0) + g.lane;
        const mover = aGround ? b : bGround ? a : rank(a) > rank(b) ? a : b;
        const other = mover === a ? b : a;
        const side = Math.sign(mover.x - other.x) || (mover.lane % 2 ? 1 : -1);
        // Nobody is kept from landing for long
        if (mover.t > 5 && !mover.waiting) continue;
        const push = Math.min(1, (reach - dist) / 18);
        const moveX = side * 150 * push * dt;
        const moveY = -330 * push * dt;
        mover.x += moveX;
        mover.y = Math.max(30, mover.y + moveY);
        if (mover.activeBall) {
          mover.activeBall.x += moveX;
          mover.activeBall.y = Math.max(40, mover.activeBall.y + moveY);
        }
      }
    }
  }

  function traceGhostHem() {
    bgCtx.lineTo(12, 11);
    bgCtx.quadraticCurveTo(8, 15, 4, 11);
    bgCtx.quadraticCurveTo(0, 15, -4, 11);
    bgCtx.quadraticCurveTo(-8, 15, -12, 11);
  }

  function drawGhostSuit(o) {
    const cloth = bgCtx.createLinearGradient(-12, 0, 12, 0);
    cloth.addColorStop(0, o.main);
    cloth.addColorStop(1, o.dark);
    bgCtx.fillStyle = cloth;
    bgCtx.beginPath();
    bgCtx.moveTo(-12, 1);
    bgCtx.quadraticCurveTo(0, 4, 12, 1);
    traceGhostHem();
    bgCtx.closePath();
    bgCtx.fill();

    // Trim along the wavy hem and down the front
    bgCtx.strokeStyle = o.trim;
    bgCtx.lineWidth = 2;
    bgCtx.lineCap = "round";
    bgCtx.lineJoin = "round";
    bgCtx.beginPath();
    bgCtx.moveTo(12, 10.6);
    traceGhostHem();
    bgCtx.stroke();
    bgCtx.lineWidth = 1.6;
    bgCtx.beginPath();
    bgCtx.moveTo(0, 3);
    bgCtx.lineTo(0, 12);
    bgCtx.stroke();

    // Belt with a gold buckle
    bgCtx.fillStyle = o.belt;
    bgCtx.fillRect(-12, 5.6, 24, 2.5);
    bgCtx.strokeStyle = "#ffd166";
    bgCtx.lineWidth = 1.1;
    bgCtx.strokeRect(-2, 5.2, 4, 3.3);

    // Fluffy collar
    bgCtx.strokeStyle = o.trim;
    bgCtx.lineWidth = 2.8;
    bgCtx.beginPath();
    bgCtx.moveTo(-11.6, 1.2);
    bgCtx.quadraticCurveTo(0, 4.6, 11.6, 1.2);
    bgCtx.stroke();
  }

  function drawGhostHat(o, sway, flutter) {
    // Drawn leaning right, then mirrored when the tip hangs to the left
    bgCtx.save();
    if (sway < 0) bgCtx.scale(-1, 1);
    sway = Math.abs(sway);
    const tipX = sway * 13;
    const tipY = -19 + flutter;
    const cloth = bgCtx.createLinearGradient(-10, -28, 10, -10);
    cloth.addColorStop(0, o.main);
    cloth.addColorStop(1, o.dark);
    bgCtx.fillStyle = cloth;
    bgCtx.beginPath();
    bgCtx.moveTo(-10.5, -11);
    bgCtx.quadraticCurveTo(-8.5 + sway * 2, -27, sway * 3, -28);
    bgCtx.quadraticCurveTo(sway * 11, -28, tipX, tipY);
    bgCtx.quadraticCurveTo(sway * 8, -22, 10.5, -11);
    bgCtx.closePath();
    bgCtx.fill();

    bgCtx.strokeStyle = o.trim;
    bgCtx.lineWidth = 4;
    bgCtx.lineCap = "round";
    bgCtx.beginPath();
    bgCtx.moveTo(-10.5, -10.8);
    bgCtx.quadraticCurveTo(0, -14, 10.5, -10.8);
    bgCtx.stroke();

    bgCtx.fillStyle = o.tip;
    bgCtx.beginPath();
    bgCtx.arc(tipX, tipY + 1, 3, 0, Math.PI * 2);
    bgCtx.fill();
    bgCtx.restore();
  }

  function drawGhosts(timeSec) {
    for (const g of ghosts) {
      if (g.alpha <= 0.01) continue;
      const bob = reduceMotion ? 0 : Math.sin(timeSec * 5 + g.targetX) * 2.5;
      bgCtx.save();
      bgCtx.globalAlpha = g.alpha;
      bgCtx.translate(g.x, g.y + bob);

      // Cute translucent white ghost body
      bgCtx.fillStyle = "rgba(244, 246, 250, 0.92)";
      bgCtx.beginPath();
      bgCtx.arc(0, -4, 12, Math.PI, 0, false);
      traceGhostHem();
      bgCtx.closePath();
      bgCtx.fill();
      drawGhostSuit(g.outfit);

      // Ghost eyes looking toward work
      bgCtx.fillStyle = "#1c1e22";
      const ex = g.dir * 2.2;
      bgCtx.beginPath();
      bgCtx.arc(-3.5 + ex, -4, 1.8, 0, Math.PI * 2);
      bgCtx.arc(3.5 + ex, -4, 1.8, 0, Math.PI * 2);
      bgCtx.fill();

      // Rosy cheeks
      bgCtx.fillStyle = "rgba(255, 120, 120, 0.4)";
      bgCtx.beginPath();
      bgCtx.arc(-6.6 + ex, -1, 1.6, 0, Math.PI * 2);
      bgCtx.arc(6.6 + ex, -1, 1.6, 0, Math.PI * 2);
      bgCtx.fill();

      drawGhostHat(
        g.outfit,
        g.hatSway,
        reduceMotion ? 0 : Math.sin(timeSec * 6 + g.targetX) * 1.2
      );

      bgCtx.restore();
    }
  }

  if (ghostBtn) {
    ghostBtn.addEventListener("click", (e) => {
      e.preventDefault();
      if (!snowEnabled) setSnow(true);
      spawnGhostBuilder();
    });
  }

  buildGrainPattern();
  buildSprites();
  layout();

  window.addEventListener("resize", layout);

  if (typeof ResizeObserver !== "undefined") {
    // Also follow layout changes that happen without a window resize (sidebar, multi-line input)
    const observer = new ResizeObserver(layout);
    if (dockEl) {
      observer.observe(dockEl);
      observer.observe(findChatBox());
    }
    if (bgCanvas.parentElement) observer.observe(bgCanvas.parentElement);
  }

  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener("change", () => {
      reduceMotion = motionQuery.matches;
      layout();
    });
  }
})();
