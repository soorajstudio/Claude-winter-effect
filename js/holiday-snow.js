(function () {
  "use strict";

  const bgCanvas = document.querySelector("canvas.cursor-grab");
  const dockCanvas = document.querySelector('canvas[dir="ltr"]');
  const dockEl = document.getElementById("dock");
  const toggleBtn = document.querySelector(
    'button[aria-label*="snow" i]:not(#btn-snowplow)'
  );
  const auroraBtn = document.getElementById("btn-aurora");
  const snowplowBtn = document.getElementById("btn-snowplow");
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
  function initFlakes(w, h) {
    flakes.length = 0;
    const count = Math.min(260, Math.max(130, Math.floor((w * h) / 6500)));
    for (let i = 0; i < count; i++) {
      flakes.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 0.9 + Math.random() * 1.9,
        vy: 22 + Math.random() * 34,
        vx: -5 + Math.random() * 10,
        phase: Math.random() * Math.PI * 2,
        freq: 0.6 + Math.random() * 1.1,
        amp: 5 + Math.random() * 12,
        alpha: 0.3 + Math.random() * 0.6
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
    if (flakes.length === 0) initFlakes(bgW, bgH);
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
  let cols = 0;
  let heights = new Float32Array(0);
  // Bottom viewport heightmap on bgCanvas (piles up falling snow along the bottom of the screen)
  let bottomCols = 0;
  let bottomHeights = new Float32Array(0);
  // Greeting text-top snow heightmap ("Happy Christmas, Sooraj")
  const greetingEl = document.querySelector("[data-new-page-greeting-text]");
  let textLeft = 0,
    textWidth = 0,
    textTopY = 0;
  let textCols = 0;
  let textHeights = new Float32Array(0);
  let textSpillAccum = 0;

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
  function depositSnowAt(globalX, radiusPx, depthToAdd, targetY) {
    const onDock =
      globalX >= dockLeft &&
      globalX <= dockLeft + dockW &&
      (targetY === undefined || targetY <= dockTop + dockH + 10);

    if (onDock && cols > 0) {
      const localX = globalX - dockLeft;
      const iMin = Math.max(0, Math.floor((localX - radiusPx) / STEP));
      const iMax = Math.min(cols - 1, Math.ceil((localX + radiusPx) / STEP));
      const maxH = 72;

      for (let i = iMin; i <= iMax; i++) {
        const dist = Math.abs(i * STEP - localX);
        if (dist >= radiusPx) continue;
        const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
        heights[i] = Math.min(maxH, heights[i] + depthToAdd * weight);
      }
      return;
    }

    if (bottomCols > 0) {
      const iMin = Math.max(0, Math.floor((globalX - radiusPx) / STEP));
      const iMax = Math.min(bottomCols - 1, Math.ceil((globalX + radiusPx) / STEP));
      const maxH = 135;

      for (let i = iMin; i <= iMax; i++) {
        const dist = Math.abs(i * STEP - globalX);
        if (dist >= radiusPx) continue;
        const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
        bottomHeights[i] = Math.min(maxH, bottomHeights[i] + depthToAdd * weight);
      }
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
    reverseCooldown: 0
  };

  function startSnowplow() {
    if (plow.active) return;
    plow.active = true;
    plow.phase = "dock";
    plow.dir = 1;
    plow.x = dockLeft + 18;
    plow.reversing = false;
    plow.reverseUntilX = 0;
    plow.reverseCount = 0;
    plow.reverseCooldown = 0;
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

  function positionDockCanvas() {
    if (!dockEl) return;
    const composer =
      dockEl.querySelector('[data-cds="ChatComposerDock"]') || dockEl;
    const roundedBox =
      composer.querySelector('[class*="rounded"]') || composer;
    const compRect = composer.getBoundingClientRect();
    const bgRect = bgCanvas.getBoundingClientRect();
    const offsetParent = dockCanvas.offsetParent || document.body;
    const parentRect = offsetParent.getBoundingClientRect();

    const parsedR = parseFloat(getComputedStyle(roundedBox).borderTopLeftRadius);
    dockCornerR = Number.isFinite(parsedR) && parsedR > 2 ? Math.min(28, parsedR) : 18;

    dockW = Math.max(280, Math.round(compRect.width || 656));
    dockH = 168;
    dockFlatBottom = dockH - Math.ceil(dockCornerR) - 2;

    dockLeft = compRect.left - bgRect.left;
    dockTop = compRect.top - bgRect.top - dockFlatBottom;

    const relLeft = compRect.left - parentRect.left;
    const relTop = compRect.top - parentRect.top - dockFlatBottom;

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
    positionTextSnow();
  }

  function positionTextSnow() {
    if (!greetingEl) return;
    const gRect = greetingEl.getBoundingClientRect();
    const bgRect = bgCanvas.getBoundingClientRect();
    textLeft = gRect.left - bgRect.left;
    textWidth = Math.max(40, gRect.width);
    textTopY = gRect.top - bgRect.top + 6;
    const newCols = Math.ceil(textWidth / STEP) + 1;
    const next = new Float32Array(newCols);
    if (textHeights.length > 0 && textCols > 1) {
      for (let i = 0; i < newCols; i++) {
        const oldIdx = Math.min(
          textHeights.length - 1,
          Math.round((i / Math.max(1, newCols - 1)) * (textHeights.length - 1))
        );
        next[i] = textHeights[oldIdx];
      }
    }
    textCols = newCols;
    textHeights = next;
  }

  function getTextSnowSurfaceY(globalX) {
    if (textCols === 0) return textTopY;
    const localX = Math.max(0, Math.min(textWidth, globalX - textLeft));
    const fIdx = Math.max(0, Math.min(textCols - 1, localX / STEP));
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(textCols - 1, i0 + 1);
    const frac = fIdx - i0;
    const h = textHeights[i0] * (1 - frac) + textHeights[i1] * frac;
    return textTopY - h;
  }

  function depositTextSnowAt(globalX, radiusPx, depthToAdd) {
    if (textCols === 0) return;
    const localX = globalX - textLeft;
    const iMin = Math.max(0, Math.floor((localX - radiusPx) / STEP));
    const iMax = Math.min(textCols - 1, Math.ceil((localX + radiusPx) / STEP));
    for (let i = iMin; i <= iMax; i++) {
      const dist = Math.abs(i * STEP - localX);
      if (dist >= radiusPx) continue;
      const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
      textHeights[i] = Math.min(18, textHeights[i] + depthToAdd * weight);
    }
  }

  function isOverDockSurface(globalX, yHint) {
    return (
      globalX >= dockLeft - 8 &&
      globalX <= dockLeft + dockW + 8 &&
      (yHint === undefined || yHint <= dockTop + dockH + 14)
    );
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

  function getSnowSurfaceY(globalX, yHint) {
    if (!isOverDockSurface(globalX, yHint)) {
      return getBottomSnowSurfaceY(globalX);
    }
    const localX = Math.max(0, Math.min(dockW, globalX - dockLeft));
    if (cols === 0) return dockTop + dockFlatBottom;
    const fIdx = Math.max(0, Math.min(cols - 1, localX / STEP));
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(cols - 1, i0 + 1);
    const frac = fIdx - i0;
    const h = heights[i0] * (1 - frac) + heights[i1] * frac;
    return dockTop + dockFlatBottom + getDockCornerDrop(localX) - h;
  }

  function consumeSnowAt(globalX, radiusPx, depthToTake, yHint) {
    const onDock =
      globalX >= dockLeft &&
      globalX <= dockLeft + dockW &&
      (yHint === undefined || yHint <= dockTop + dockH + 14);

    if (onDock && cols > 0) {
      const localX = globalX - dockLeft;
      const iMin = Math.max(0, Math.floor((localX - radiusPx) / STEP));
      const iMax = Math.min(cols - 1, Math.ceil((localX + radiusPx) / STEP));

      let totalTaken = 0;
      for (let i = iMin; i <= iMax; i++) {
        const dist = Math.abs(i * STEP - localX);
        if (dist >= radiusPx) continue;
        const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
        const avail = Math.max(0, heights[i] - MIN_ROLL_SNOW);
        const take = Math.min(avail, depthToTake * weight);
        if (take > 0) {
          heights[i] -= take;
          totalTaken += take;
        }
      }
      return totalTaken;
    }

    if (bottomCols > 0) {
      const iMin = Math.max(0, Math.floor((globalX - radiusPx) / STEP));
      const iMax = Math.min(bottomCols - 1, Math.ceil((globalX + radiusPx) / STEP));

      let totalTaken = 0;
      for (let i = iMin; i <= iMax; i++) {
        const dist = Math.abs(i * STEP - globalX);
        if (dist >= radiusPx) continue;
        const weight = Math.cos((dist / radiusPx) * Math.PI * 0.5);
        const avail = Math.max(0, bottomHeights[i] - MIN_ROLL_SNOW);
        const take = Math.min(avail, depthToTake * weight);
        if (take > 0) {
          bottomHeights[i] -= take;
          totalTaken += take;
        }
      }
      return totalTaken;
    }

    return 0;
  }

  function rollAndGrowBall(ball, distMoved, moveDir) {
    if (distMoved < 0.4 || ball.r >= 34) return;

    const contactW = Math.max(10, ball.r * 0.85);
    const depth = distMoved * 0.16;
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

  function collapseChain(chain) {
    const centerX = chain[0].x;
    for (const b of chain) {
      const ballArea = Math.PI * b.r * b.r;
      const clodCount = Math.max(14, Math.min(38, Math.round(b.r * 1.3)));
      const snowPerClod = (ballArea * 0.12) / clodCount;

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

      const idx = balls.indexOf(b);
      if (idx !== -1) balls.splice(idx, 1);
    }
  }

  function checkWeightStability() {
    const checked = new Set();
    for (const b of [...balls]) {
      if (checked.has(b) || !b.stackBelow) continue;
      const { chain } = getChainInfo(b);
      for (const m of chain) checked.add(m);
      if (chain.length < 2) continue;

      let unstable = chain.length >= 4;
      for (let i = 0; i < chain.length - 1 && !unstable; i++) {
        const support = chain[i];
        const supportMass = support.r * support.r;
        const above = chain[i + 1];
        if (above.r > support.r * 0.98) {
          unstable = true;
          break;
        }
        let totalAboveMass = 0;
        for (let j = i + 1; j < chain.length; j++) {
          totalAboveMass += chain[j].r * chain[j].r;
        }
        if (totalAboveMass > supportMass * 1.38) {
          unstable = true;
          break;
        }
      }

      if (unstable) {
        collapseChain(chain);
      }
    }
  }

  function tryStackBall(ball) {
    if (ball.stackBelow) return false;
    for (const other of balls) {
      if (other === ball || other.grabbed || other.stackAbove) continue;
      const { chain } = getChainInfo(other);
      if (chain.includes(ball)) continue;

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
  let pointerVX = 0;
  let pointerVY = 0;

  function isInsideChatInput(target, pos) {
    if (!target || !target.closest) return false;
    if (
      target.closest(
        'button, a, input, textarea, select, [role="button"], [contenteditable="true"]'
      )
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
    if (!snowEnabled || e.button !== 0) return;
    if (
      e.target &&
      e.target.closest &&
      e.target.closest(
        'button, a, input, textarea, select, [role="button"], [contenteditable="true"]'
      )
    ) {
      return;
    }

    const pos = toCanvasCoords(e);
    lastPointerX = pos.x;
    lastPointerY = pos.y;
    pointerVX = 0;
    pointerVY = 0;

    // Always check snowballs FIRST so single-click selection works reliably even near the dock edge
    const hit = findBallAt(pos.x, pos.y);
    if (hit) {
      e.preventDefault();
      if (window.getSelection) window.getSelection().removeAllRanges();
      detachBall(hit);
      hit.grabbed = true;
      hit.vx = 0;
      hit.vy = 0;
      grabbedBall = hit;
      scrapingFloor = false;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "grabbing";
      return;
    }

    if (isInsideChatInput(e.target, pos)) return;
    if (
      pos.y > dockTop + dockFlatBottom + 8 &&
      pos.x >= dockLeft &&
      pos.x <= dockLeft + dockW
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
      document.body.style.cursor = "grabbing";
    }
  });

  window.addEventListener("pointermove", (e) => {
    if (!snowEnabled) return;
    const pos = toCanvasCoords(e);
    const dx = pos.x - lastPointerX;
    const dy = pos.y - lastPointerY;

    if (scrapingFloor) {
      const dist = Math.hypot(dx, dy);
      const onDockFloor =
        pos.x >= dockLeft &&
        pos.x <= dockLeft + dockW &&
        pos.y <= dockTop + dockH + 14;
      const onBottomFloor = pos.y >= getBottomSnowSurfaceY(pos.x) - 40;
      if (dist > 1 && (onDockFloor || onBottomFloor)) {
        const taken = consumeSnowAt(pos.x, 14, dist * 0.22, pos.y);
        scrapeGathered += taken;
        emitSparks(
          pos.x,
          getSnowSurfaceY(pos.x, pos.y),
          -dx * 3,
          -15,
          Math.min(4, Math.max(1, Math.floor(dist / 5)))
        );
        if (scrapeGathered >= 10) {
          const r = 10;
          const surfY = getSnowSurfaceY(pos.x, pos.y);
          const b = createBall(pos.x, surfY - r, r);
          b.grabbed = true;
          grabbedBall = b;
          scrapingFloor = false;
          scrapeGathered = 0;
          emitSparks(pos.x, surfY, 0, -35, 6);
        }
      }
      lastPointerX = pos.x;
      lastPointerY = pos.y;
      return;
    }

    if (!grabbedBall) return;
    pointerVX = dx * 28;
    pointerVY = dy * 28;

    const prevX = grabbedBall.x;
    grabbedBall.x = pos.x;
    grabbedBall.y = pos.y;

    const onDock = isOverDockSurface(grabbedBall.x, grabbedBall.y + grabbedBall.r);
    const floorY = onDock
      ? dockTop + dockFlatBottom + getDockCornerDrop(Math.max(0, Math.min(dockW, grabbedBall.x - dockLeft)))
      : bgH;
    const surfY = getSnowSurfaceY(grabbedBall.x, grabbedBall.y + grabbedBall.r);
    if (grabbedBall.y + grabbedBall.r >= surfY - 4) {
      const prevY = grabbedBall.y;
      grabbedBall.y = Math.min(surfY - grabbedBall.r, floorY - grabbedBall.r);
      if (Math.abs(prevY - (surfY - grabbedBall.r)) < 40) {
        const dist = Math.abs(grabbedBall.x - prevX);
        const dir = Math.sign(grabbedBall.x - prevX) || 1;
        rollAndGrowBall(grabbedBall, dist, dir);
        // Re-clamp after radius growth so it stays strictly on top of the floor
        grabbedBall.y = Math.min(
          getSnowSurfaceY(grabbedBall.x, grabbedBall.y + grabbedBall.r) -
            grabbedBall.r,
          floorY - grabbedBall.r
        );
      }
    }

    // Immediate collision check while dragging so grabbed ball pushes or destroys others
    resolveBallCollisions(grabbedBall, pointerVX, pointerVY);

    lastPointerX = pos.x;
    lastPointerY = pos.y;
  });

  function releaseGrabbed() {
    scrapingFloor = false;
    document.body.style.userSelect = "";
    if (!grabbedBall) {
      document.body.style.cursor = "";
      return;
    }
    const b = grabbedBall;
    b.grabbed = false;
    b.vx = Math.max(-360, Math.min(360, pointerVX));
    b.vy = Math.max(-360, Math.min(360, pointerVY));
    tryStackBall(b);
    grabbedBall = null;
    document.body.style.cursor = "";
  }

  window.addEventListener("pointerup", releaseGrabbed);
  window.addEventListener("pointercancel", releaseGrabbed);

  function spawnPlowSpillBehind(x, y, dir, amount, count) {
    for (let k = 0; k < count; k++) {
      if (snowClods.length >= 240) break;
      snowClods.push({
        x: x + dir * 20,
        y: y - 16 - Math.random() * 14,
        vx: -dir * (85 + Math.random() * 95),
        vy: -95 - Math.random() * 95,
        r: 2.2 + Math.random() * 2.5,
        snowAmount: amount,
        ignoreDock: plow.phase === "bottom",
        shade: Math.random() > 0.45 ? "#f5f4f0" : "#e5e6ea"
      });
    }
  }

  function updatePlow(dt) {
    if (!plow.active) return;
    if (plow.reverseCooldown > 0) {
      plow.reverseCooldown = Math.max(0, plow.reverseCooldown - dt);
    }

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
              const share = pushTotal / 6;
              heights[aheadIdx] = Math.min(72, heights[aheadIdx] + share);
              remaining -= share;
            }
          }
          // If at the right edge of the dock, the pushed snow spills off onto the bottom floor
          if (remaining > 0.5 && snowClods.length < 220) {
            snowClods.push({
              x: dockLeft + dockW + 2,
              y: groundY + 4,
              vx: 25 + Math.random() * 35,
              vy: 15 + Math.random() * 25,
              r: 2.2 + Math.random() * 2.2,
              snowAmount: remaining * 0.8,
              ignoreDock: true,
              shade: "#f4f3ef"
            });
          }

          // ~18% scatters as sparks & small clods; heavy piles spill over the blade behind
          emitSparks(bladeX + 2, groundY - 6, 155, -75, 5, 1.25);
          if (scooped > 55 && plow.reverseCount < 3) {
            spawnPlowSpillBehind(plow.x, groundY, 1, 1.8, 3);
          }
        }
      }

      // Snowmen/snowballs hit by the blade shatter, spilling snow both ahead and behind
      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        if (
          b.y <= groundY + 35 &&
          b.x <= bladeX + b.r * 0.7 &&
          b.x >= plow.x - 36
        ) {
          emitSparks(b.x, b.y, 165, -80, 10, 1.3);
          const aheadX = Math.min(dockLeft + dockW - 8, bladeX + 18);
          depositSnowAt(aheadX, 18, b.r * 0.45, groundY);
          const spillCount = Math.max(3, Math.min(9, Math.round(b.r * 0.4)));
          const perClod = (Math.PI * b.r * b.r * 0.05) / spillCount;
          if (!plow.reversing && plow.reverseCount < 3) {
            spawnPlowSpillBehind(plow.x, groundY, 1, perClod, spillCount);
          }
          detachBall(b);
          balls.splice(i, 1);
        }
      }

      // Check if snow spilled behind the truck -> reverse to clean it up!
      if (
        !plow.reversing &&
        plow.reverseCooldown <= 0 &&
        plow.reverseCount < 3 &&
        plow.x > dockLeft + 55
      ) {
        const curIdx = Math.min(
          cols - 1,
          Math.max(0, Math.floor((plow.x - dockLeft) / STEP))
        );
        let spilledX = -1;
        for (let i = curIdx - 3; i >= 0; i--) {
          if (heights[i] > 2.2) {
            spilledX = dockLeft + i * STEP;
          }
        }
        if (spilledX !== -1) {
          plow.reversing = true;
          plow.reverseUntilX = Math.max(dockLeft + 18, spilledX - 58);
          plow.reverseCount++;
        }
      } else if (plow.reversing && plow.x <= plow.reverseUntilX) {
        plow.reversing = false;
        plow.reverseCooldown = 0.45;
      }

      if (!plow.reversing && plow.x > dockLeft + dockW - 22) {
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
              snowAmount: (edgeLeftover * 0.7) / n,
              ignoreDock: true,
              shade: "#f4f3ef"
            });
          }
        }
        for (let i = 0; i < cols; i++) heights[i] = 0;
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
            bottomHeights[aheadIdx] = Math.min(
              135,
              bottomHeights[aheadIdx] + pushTotal / 6
            );
          }
        }
        emitSparks(bladeX - 2, groundY - 6, -155, -75, 5, 1.25);
        if (scooped > 55 && plow.reverseCount < 3) {
          spawnPlowSpillBehind(plow.x, groundY, -1, 1.8, 3);
        }
      }
    }

    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      if (b.x >= bladeX - b.r * 0.7 && b.x <= plow.x + 36) {
        emitSparks(b.x, b.y, -165, -80, 10, 1.3);
        const aheadX = Math.max(8, bladeX - 18);
        depositSnowAt(aheadX, 18, b.r * 0.45, groundY);
        const spillCount = Math.max(3, Math.min(9, Math.round(b.r * 0.4)));
        const perClod = (Math.PI * b.r * b.r * 0.05) / spillCount;
        if (!plow.reversing && plow.reverseCount < 3) {
          spawnPlowSpillBehind(plow.x, groundY, -1, perClod, spillCount);
        }
        detachBall(b);
        balls.splice(i, 1);
      }
    }

    // Check if snow spilled behind the truck on the bottom floor -> reverse to clean it up!
    if (
      !plow.reversing &&
      plow.reverseCooldown <= 0 &&
      plow.reverseCount < 3 &&
      plow.x < bgW - 55
    ) {
      const curIdx = Math.max(
        0,
        Math.min(bottomCols - 1, Math.floor(plow.x / STEP))
      );
      let spilledX = -1;
      for (let i = curIdx + 3; i < bottomCols; i++) {
        if (bottomHeights[i] > 2.2) {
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

    if (!plow.reversing && plow.x < -120) {
      plow.active = false;
      for (let i = 0; i < cols; i++) heights[i] = 0;
      for (let i = 0; i < bottomCols; i++) bottomHeights[i] = 0;
      balls.length = 0;
      snowClods.length = 0;
    }
  }

  function destroyBall(b, impactVX, impactVY) {
    const ballArea = Math.PI * b.r * b.r;
    const clodCount = Math.max(10, Math.min(28, Math.round(b.r * 1.1)));
    const snowPerClod = (ballArea * 0.1) / clodCount;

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
    detachBall(b);
    const idx = balls.indexOf(b);
    if (idx !== -1) balls.splice(idx, 1);
    if (above) {
      above.vy = -20;
    }
  }

  function resolveBallCollisions(activeGrabbed, grabVX, grabVY) {
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (!a) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (!b) continue;
        if (a.stackBelow === b || b.stackBelow === a) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (a.ghostHeld || b.ghostHeld) continue;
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

        const avx = a === activeGrabbed ? grabVX : a.vx;
        const avy = a === activeGrabbed ? grabVY : a.vy;
        const bvx = b === activeGrabbed ? grabVX : b.vx;
        const bvy = b === activeGrabbed ? grabVY : b.vy;
        const relSpeed = Math.hypot(avx - bvx, avy - bvy);

        // If one ball is bigger and hits the smaller one, destroy the smaller ball!
        const aHitsB = a.grabbed || Math.hypot(avx, avy) >= Math.hypot(bvx, bvy);
        if (a.r > b.r * 1.15 && (aHitsB || relSpeed > 45)) {
          destroyBall(b, avx, avy);
          j--;
          continue;
        }
        if (b.r > a.r * 1.15 && (!aHitsB || relSpeed > 45)) {
          destroyBall(a, bvx, bvy);
          i--;
          break;
        }

        // Otherwise push apart & transfer momentum so balls never pass through each other
        const nx = dist > 0.001 ? dx / dist : 1;
        const ny = dist > 0.001 ? dy / dist : 0;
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
          const mA = a.r * a.r;
          const mB = b.r * b.r;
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
    const maxSlope = 1.25;
    // Angle-of-repose relaxation
    for (let p = 0; p < 5; p++) {
      for (let i = 0; i < len - 1; i++) {
        const diff = arr[i] - arr[i + 1];
        if (Math.abs(diff) > maxSlope) {
          const transfer = (Math.abs(diff) - maxSlope) * 0.25;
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
    // Curvature diffusion (Laplacian smoothing) rounds sharp triangular peaks & V-valleys into soft snowdrifts
    for (let p = 0; p < 3; p++) {
      let prev = arr[0];
      for (let i = 1; i < len - 1; i++) {
        const cur = arr[i];
        const next = arr[i + 1];
        const laplacian = prev - 2 * cur + next;
        arr[i] = cur + laplacian * 0.22;
        prev = cur;
      }
    }
  }

  function updatePhysics(dt) {
    updatePlow(dt);

    // 1. Natural snowbank physics (angle of repose + curvature rounding)
    relaxHeightmap(heights, cols);
    relaxHeightmap(bottomHeights, bottomCols);
    if (textCols > 2) {
      relaxHeightmap(textHeights, textCols);
      const maxTextSnow = 9.5;
      for (let i = 0; i < textCols; i++) {
        const edgeLimit = i === 0 || i === textCols - 1 ? 1.5 : maxTextSnow;
        if (textHeights[i] > edgeLimit) {
          const spill = (textHeights[i] - edgeLimit) * 0.4;
          textHeights[i] -= spill;
          textSpillAccum += spill;
          if (textSpillAccum >= 1.4 && snowClods.length < 220) {
            const amount = Math.min(textSpillAccum, 2.4);
            textSpillAccum -= amount;
            snowClods.push({
              x: textLeft + i * STEP + (Math.random() - 0.5) * 4,
              y: textTopY - textHeights[i] + 2,
              vx: (Math.random() - 0.5) * 26,
              vy: 12 + Math.random() * 18,
              r: 1.5 + Math.random() * 1.4,
              snowAmount: amount * 0.85,
              ignoreDock: false,
              shade: Math.random() > 0.45 ? "#f5f4f0" : "#e6e7eb"
            });
          }
        }
      }
    }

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
              snowAmount: amount * 0.9,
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
              snowAmount: amount * 0.9,
              ignoreDock: true,
              shade: Math.random() > 0.45 ? "#f5f4f0" : "#e6e7eb"
            });
          }
        }
      }
    }

    // 2. Collapse & edge-spill snow clods falling onto the floor
    const gravity = 640;
    for (let i = snowClods.length - 1; i >= 0; i--) {
      const c = snowClods[i];
      c.vy += gravity * dt;
      c.vx *= 1 - Math.min(0.4, dt * 1.1);
      c.x += c.vx * dt;
      c.y += c.vy * dt;

      if (c.x < -20 || c.x > bgW + 20 || c.y > bgH + 20) {
        snowClods.splice(i, 1);
        continue;
      }

      const surfY = c.ignoreDock
        ? getBottomSnowSurfaceY(c.x)
        : getSnowSurfaceY(c.x, c.y);
      if (c.y >= surfY) {
        depositSnowAt(c.x, 18, c.snowAmount * 0.9, c.ignoreDock ? bgH : c.y);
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
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      if (b.x < b.r + 4) {
        b.x = b.r + 4;
        b.vx = Math.abs(b.vx) * 0.4;
      } else if (b.x > bgW - b.r - 4) {
        b.x = bgW - b.r - 4;
        b.vx = -Math.abs(b.vx) * 0.4;
      }

      if (b.vy > 0 && tryStackBall(b)) continue;

      const onDock = isOverDockSurface(b.x, b.y + b.r);
      const floorY = onDock
        ? dockTop + dockFlatBottom + getDockCornerDrop(Math.max(0, Math.min(dockW, b.x - dockLeft)))
        : bgH;
      const surfY = getSnowSurfaceY(b.x, b.y + b.r);
      const maxY = Math.min(surfY - b.r, floorY - b.r);
      if (b.y >= maxY) {
        b.y = maxY;
        if (b.vy > 85) {
          emitSparks(b.x, surfY, b.vx * 0.3, -15, 4);
          b.vy = -b.vy * 0.16;
        } else {
          b.vy = 0;
        }

        b.vx *= Math.pow(0.15, dt);
        if (Math.abs(b.vx) < 3) b.vx = 0;

        const rolled = Math.abs(b.x - oldX);
        const dir = Math.sign(b.x - oldX) || 1;
        rollAndGrowBall(b, rolled, dir);
        // Re-clamp after radius growth so the ball never dips into the floor
        b.y = Math.min(
          getSnowSurfaceY(b.x, b.y + b.r) - b.r,
          floorY - b.r
        );
      } else {
        b.vx *= 1 - Math.min(0.4, dt * 0.4);
      }
    }

    // 5. Ball-to-ball push & bigger-destroys-smaller collisions
    resolveBallCollisions(grabbedBall, pointerVX, pointerVY);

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
    }

    // 7. Animated ghost builders
    updateGhosts(dt);
  }

  function drawAurora(timeSec) {
    if (auroraAlpha <= 0.01) return;
    bgCtx.save();
    bgCtx.globalCompositeOperation = "screen";
    bgCtx.globalAlpha = auroraAlpha;

    const ribbons = [
      { yBase: bgH * 0.14, amp: 24, freq: 0.0045, speed: 0.45, h: 130, c1: "rgba(42, 245, 160, 0.36)", c2: "rgba(34, 211, 238, 0.16)" },
      { yBase: bgH * 0.19, amp: 32, freq: 0.0036, speed: -0.35, h: 150, c1: "rgba(56, 189, 248, 0.28)", c2: "rgba(168, 85, 247, 0.18)" },
      { yBase: bgH * 0.11, amp: 18, freq: 0.006, speed: 0.6, h: 105, c1: "rgba(192, 132, 252, 0.22)", c2: "rgba(42, 245, 160, 0.12)" }
    ];

    for (const r of ribbons) {
      const grad = bgCtx.createLinearGradient(0, r.yBase - r.h * 0.4, 0, r.yBase + r.h);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(0.28, r.c1);
      grad.addColorStop(0.65, r.c2);
      grad.addColorStop(1, "rgba(0,0,0,0)");

      bgCtx.fillStyle = grad;
      bgCtx.beginPath();
      bgCtx.moveTo(0, r.yBase + r.h);
      for (let x = 0; x <= bgW; x += 20) {
        const y =
          r.yBase +
          Math.sin(x * r.freq + timeSec * r.speed) * r.amp +
          Math.cos(x * r.freq * 1.8 - timeSec * r.speed * 0.7) * (r.amp * 0.45);
        bgCtx.lineTo(x, y);
      }
      bgCtx.lineTo(bgW, r.yBase + r.h);
      bgCtx.closePath();
      bgCtx.fill();
    }

    bgCtx.restore();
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

    const blink = 0.5 + 0.5 * Math.sin(timeSec * 14);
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
    grad.addColorStop(0, "#f4f4f2");
    grad.addColorStop(0.6, "#e6e7e9");
    grad.addColorStop(1, "#d0d3d8");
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

  function drawTextSnow() {
    if (textCols < 2) return;
    let maxH = 0;
    for (let i = 0; i < textCols; i++) {
      if (textHeights[i] > maxH) maxH = textHeights[i];
    }
    if (maxH < 0.35) return;

    bgCtx.save();
    bgCtx.beginPath();
    bgCtx.moveTo(textLeft, textTopY + 1);
    bgCtx.lineTo(textLeft, textTopY - textHeights[0]);

    for (let i = 0; i < textCols - 1; i++) {
      const x0 = textLeft + i * STEP;
      const y0 = textTopY - textHeights[i];
      const x1 = textLeft + Math.min(textWidth, (i + 1) * STEP);
      const y1 = textTopY - textHeights[i + 1];
      bgCtx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
    }

    const lastX = textLeft + Math.min(textWidth, (textCols - 1) * STEP);
    const lastY = textTopY - textHeights[textCols - 1];
    bgCtx.lineTo(lastX, lastY);
    bgCtx.lineTo(textLeft + textWidth, textTopY + 1);
    bgCtx.closePath();

    const grad = bgCtx.createLinearGradient(0, textTopY - 12, 0, textTopY + 1);
    grad.addColorStop(0, "#f5f5f3");
    grad.addColorStop(1, "#dfe1e5");
    bgCtx.fillStyle = grad;
    bgCtx.fill();

    if (grainPattern) {
      bgCtx.fillStyle = grainPattern;
      bgCtx.fill();
    }

    bgCtx.strokeStyle = "rgba(255, 255, 255, 0.5)";
    bgCtx.lineWidth = 1;
    bgCtx.stroke();
    bgCtx.restore();
  }

  function drawSnowbank() {
    if (cols < 2) return;
    let maxH = 0;
    for (let i = 0; i < cols; i++) {
      if (heights[i] > maxH) maxH = heights[i];
    }
    if (maxH < 0.35) return;

    dockCtx.save();
    dockCtx.beginPath();

    const getTopY = (i) => {
      const x = Math.min(dockW, i * STEP);
      const dEdge = Math.min(x, dockW - x);
      const t = Math.min(1, Math.max(0, dEdge / 12));
      const smooth = t * (2 - t);
      const h = heights[i] * (0.2 + 0.8 * smooth);
      return dockFlatBottom + getDockCornerDrop(x) - h;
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
    grad.addColorStop(0, "#f4f4f2");
    grad.addColorStop(0.6, "#e6e7e9");
    grad.addColorStop(1, "#d0d3d8");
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

  function drawBallAndFeatures(b, timeSec) {
    const { index, length } = getChainInfo(b);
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
    g.addColorStop(0.75, "#eef0f2");
    g.addColorStop(1, "#d5d8de");
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    bgCtx.fill();

    if (length >= 3 && isTop) {
      const neckY = b.y + b.r * 0.82;
      const flutter = Math.sin(timeSec * 2.6 + b.id) * 2.0 * scale;
      bgCtx.fillStyle = "#d96540";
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
    }
  }

  function render(now) {
    const dt = Math.min(0.04, (now - lastTime) / 1000);
    lastTime = now;
    const timeSec = now / 1000;

    wind += (targetWind - wind) * Math.min(1, dt * 3);
    const targetAurora = auroraEnabled ? 1 : 0;
    auroraAlpha += (targetAurora - auroraAlpha) * Math.min(1, dt * 3.5);

    bgCtx.clearRect(0, 0, bgW, bgH);
    dockCtx.clearRect(0, 0, dockW, dockH);

    drawAurora(timeSec);

    if (snowEnabled || plow.active || sparks.length > 0) {
      updatePhysics(dt);
    }

    if (snowEnabled) {
      // Gentle uniform snowfall buildup across the entire dock and bottom floor so the whole area fills evenly
      if (!plow.active) {
        const dockFillRate = 2.4 * dt;
        for (let i = 1; i < cols - 1; i++) {
          if (heights[i] < 24) heights[i] = Math.min(24, heights[i] + dockFillRate);
        }
        const botFillRate = 2.8 * dt;
        for (let i = 0; i < bottomCols; i++) {
          if (bottomHeights[i] < 32) bottomHeights[i] = Math.min(32, bottomHeights[i] + botFillRate);
        }
      }

      for (const f of flakes) {
        f.y += f.vy * dt;
        f.x +=
          (f.vx + wind + Math.sin(timeSec * f.freq + f.phase) * f.amp) * dt;

        // Build snow up on the greeting text, dock floor, and bottom of the screen
        if (!plow.active) {
          if (
            textCols > 0 &&
            f.x >= textLeft + 3 &&
            f.x <= textLeft + textWidth - 3 &&
            f.y >= getTextSnowSurfaceY(f.x) &&
            f.y <= textTopY + 4 &&
            Math.random() < 0.65
          ) {
            depositTextSnowAt(f.x, 10, 0.85);
            f.y = -6;
            f.x = Math.random() * bgW;
          } else if (
            f.x >= dockLeft &&
            f.x <= dockLeft + dockW &&
            f.y >= getSnowSurfaceY(f.x, f.y) &&
            f.y <= dockTop + dockH + 8
          ) {
            depositSnowAt(f.x, 22, 1.35, f.y);
            f.y = -6;
            f.x = Math.random() * bgW;
          } else if (f.y >= getBottomSnowSurfaceY(f.x)) {
            depositSnowAt(f.x, 26, 1.5, bgH);
            f.y = -6;
            f.x = Math.random() * bgW;
          }
        }

        if (f.y > bgH + 6) {
          f.y = -6;
          f.x = Math.random() * bgW;
        }
        if (f.x > bgW + 8) f.x = -8;
        if (f.x < -8) f.x = bgW + 8;

        bgCtx.fillStyle = "rgba(245, 247, 250, " + f.alpha + ")";
        bgCtx.beginPath();
        bgCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        bgCtx.fill();
      }
    }

    drawSnowbank();
    drawBottomSnowbank();
    drawTextSnow();

    if (snowEnabled || plow.active) {
      const ordered = [...balls].sort((a, b) => b.y - a.y);
      for (const b of ordered) {
        drawBallAndFeatures(b, timeSec);
      }
    }

    for (const c of snowClods) {
      bgCtx.fillStyle = c.shade;
      bgCtx.beginPath();
      bgCtx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    drawSnowplow(timeSec);
    drawGhosts(timeSec);

    for (const s of sparks) {
      const a = Math.max(0, Math.min(1, s.life / s.maxLife));
      bgCtx.fillStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
      bgCtx.beginPath();
      bgCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      bgCtx.fill();
    }

    requestAnimationFrame(render);
  }

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      snowEnabled = !snowEnabled;
      toggleBtn.setAttribute(
        "aria-label",
        snowEnabled ? "Turn snow off" : "Turn snow on"
      );
      toggleBtn.setAttribute("aria-pressed", String(snowEnabled));
    });
  }

  if (auroraBtn) {
    auroraBtn.addEventListener("click", () => {
      auroraEnabled = !auroraEnabled;
      auroraBtn.setAttribute("aria-pressed", String(auroraEnabled));
    });
  }

  if (snowplowBtn) {
    snowplowBtn.addEventListener("click", startSnowplow);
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

  function isNearOtherGhost(x, onBottom, self) {
    for (const other of ghosts) {
      if (other === self || other.phase === "leave") continue;
      if (other.rollFloorBottom === onBottom && Math.abs(other.rollGoalX - x) < 42) {
        return true;
      }
    }
    return false;
  }

  function findSnowiestSpot(preferBottom, self) {
    let bestDockX = dockLeft + dockW * 0.5;
    let bestDockH = 0;
    for (let i = 2; i < cols - 2; i++) {
      const cx = dockLeft + i * STEP;
      const score = heights[i] - (isNearOtherGhost(cx, false, self) ? heights[i] * 0.65 : 0);
      if (heights[i] >= 2.2 && score > bestDockH) {
        bestDockH = heights[i];
        bestDockX = cx;
      }
    }

    let bestBotX = bgW * 0.5;
    let bestBotH = 0;
    for (let i = 4; i < bottomCols - 4; i++) {
      const cx = i * STEP;
      const score = bottomHeights[i] - (isNearOtherGhost(cx, true, self) ? bottomHeights[i] * 0.65 : 0);
      if (bottomHeights[i] >= 2.2 && score > bestBotH) {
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

  function findLooseBallForGhost(g) {
    let best = null;
    let bestDist = Infinity;
    for (const b of balls) {
      if (
        b === g.baseBall ||
        b === g.midBall ||
        b.grabbed ||
        b.ghostHeld ||
        b.stackBelow ||
        b.stackAbove ||
        (b._claimedByGhost && b._claimedByGhost !== g)
      ) {
        continue;
      }
      // Don't steal a base/mid ball that another ghost is actively building on
      let inUse = false;
      for (const otherG of ghosts) {
        if (otherG.baseBall === b || otherG.midBall === b) {
          inUse = true;
          break;
        }
      }
      if (inUse) continue;
      if (b.r > Math.max(26, g.targetR * 1.25)) continue;
      const d = Math.hypot(b.x - g.x, b.y - g.y);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  }

  function spawnGhostBuilder() {
    const onBottom = Math.random() < 0.38;
    const targetX = pickFreeTargetX(onBottom);
    const tiers = Math.random() > 0.35 ? 3 : 2;
    const rBase = 17 + Math.random() * 4;
    const spot = findSnowiestSpot(onBottom, null);

    const g = {
      x: bgW - 45 + (Math.random() - 0.5) * 40,
      y: 34 + Math.random() * 24,
      targetX,
      onBottom,
      tiers,
      rBase,
      stage: "base",
      phase: spot.h >= 2.2 ? "seek_snow" : "fly_in",
      t: 0,
      alpha: 0,
      dir: -1,
      rollFloorBottom: spot.h >= 2.2 ? spot.onBottom : onBottom,
      rollGoalX: spot.h >= 2.2 ? spot.x : targetX,
      activeBall: null,
      claimBall: null,
      targetR: rBase,
      baseBall: null,
      midBall: null
    };

    const loose = findLooseBallForGhost(g);
    if (loose) {
      loose._claimedByGhost = g;
      g.claimBall = loose;
      g.phase = "pick_loose";
    }
    ghosts.push(g);
  }

  function updateGhosts(dt) {
    for (let i = ghosts.length - 1; i >= 0; i--) {
      const g = ghosts[i];
      g.t += dt;

      if (plow.active && g.phase !== "leave") {
        g.phase = "leave";
        g.t = 0;
        if (g.claimBall) {
          g.claimBall._claimedByGhost = null;
          g.claimBall = null;
        }
        if (g.activeBall) {
          g.activeBall.grabbed = false;
          g.activeBall.ghostHeld = false;
        }
      }

      const homeSurfY = g.onBottom
        ? getBottomSnowSurfaceY(g.targetX)
        : getSnowSurfaceY(g.targetX, dockTop + dockFlatBottom);

      if (g.phase === "fly_in") {
        const dur = 0.45;
        const p = Math.min(1, g.t / dur);
        g.alpha = Math.min(0.92, p * 2.4);
        g.dir = g.targetX >= g.x ? 1 : -1;
        g.x += (g.targetX - g.x) * Math.min(1, dt * 7);
        g.y += (homeSurfY - 26 - g.y) * Math.min(1, dt * 7);
        const loose = findLooseBallForGhost(g);
        if (loose) {
          loose._claimedByGhost = g;
          g.claimBall = loose;
          g.phase = "pick_loose";
          g.t = 0;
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
        const dx = target.x - g.x;
        const dy = target.y - 12 - g.y;
        g.dir = dx >= 0 ? 1 : -1;
        g.x += dx * Math.min(1, dt * 7);
        g.y += dy * Math.min(1, dt * 7);
        if (Math.hypot(dx, dy) < 22) {
          target._claimedByGhost = null;
          g.claimBall = null;
          target.grabbed = true;
          target.ghostHeld = true;
          g.activeBall = target;
          g.rollFloorBottom = !isOverDockSurface(target.x, target.y + target.r);
          g.rollGoalX = target.x;
          if (target.r >= g.targetR) {
            g.phase = "carry_home";
          } else {
            g.phase = "roll_snow";
          }
          g.t = 0;
        }
      } else if (g.phase === "wait_snow") {
        // Check for existing loose snowballs first before rolling a new one
        const loose = findLooseBallForGhost(g);
        if (loose) {
          g.targetR =
            g.stage === "base"
              ? g.rBase
              : g.stage === "mid"
                ? g.rBase * 0.74
                : g.rBase * 0.54;
          loose._claimedByGhost = g;
          g.claimBall = loose;
          g.phase = "pick_loose";
          g.t = 0;
          continue;
        }
        // Hover at home position until there is snow on the floor to roll
        g.x += (g.targetX - g.x) * Math.min(1, dt * 5);
        g.y += (homeSurfY - 26 - g.y) * Math.min(1, dt * 5);
        const spot = findSnowiestSpot(g.onBottom, g);
        if (spot.h >= 2.2) {
          g.rollFloorBottom = spot.onBottom;
          g.rollGoalX = spot.x;
          g.targetR =
            g.stage === "base"
              ? g.rBase
              : g.stage === "mid"
                ? g.rBase * 0.74
                : g.rBase * 0.54;
          g.phase = "seek_snow";
          g.t = 0;
        }
      } else if (g.phase === "seek_snow") {
        const loose = findLooseBallForGhost(g);
        if (loose) {
          loose._claimedByGhost = g;
          g.claimBall = loose;
          g.phase = "pick_loose";
          g.t = 0;
          continue;
        }
        // Fly directly over to the snowy area on the floor before starting to roll
        g.alpha = Math.min(0.92, g.alpha + dt * 3);
        const spotSurfY = g.rollFloorBottom
          ? getBottomSnowSurfaceY(g.rollGoalX)
          : getSnowSurfaceY(g.rollGoalX, dockTop + dockFlatBottom);
        const dx = g.rollGoalX - g.x;
        const dy = spotSurfY - 18 - g.y;
        g.dir = dx >= 0 ? 1 : -1;
        const move = Math.min(1, dt * 6);
        g.x += dx * move;
        g.y += dy * move;
        if (Math.hypot(dx, dy) < 18) {
          const b = createBall(g.rollGoalX, spotSurfY - 5.5, 5.5);
          b.grabbed = true;
          b.ghostHeld = true;
          g.activeBall = b;
          g.phase = "roll_snow";
          g.t = 0;
          emitSparks(g.rollGoalX, spotSurfY, 0, -22, 4);
        }
      } else if (g.phase === "roll_snow") {
        const b = g.activeBall;
        if (!b || balls.indexOf(b) === -1) {
          g.phase = "wait_snow";
          g.t = 0;
          continue;
        }

        // Roll across the snowy floor, steering toward snowiest areas until targetR is reached
        const minX = g.rollFloorBottom ? 24 : dockLeft + 18;
        const maxX = g.rollFloorBottom ? bgW - 24 : dockLeft + dockW - 18;
        if (Math.abs(g.rollGoalX - b.x) < 12) {
          const spot = findSnowiestSpot(g.rollFloorBottom, g);
          if (spot.h >= 2.0) {
            g.rollFloorBottom = spot.onBottom;
            g.rollGoalX = Math.max(minX, Math.min(maxX, spot.x + (Math.random() - 0.5) * 40));
          } else {
            g.rollGoalX = b.x;
          }
        }

        const dir = Math.sign(g.rollGoalX - b.x);
        const speed = 135;
        const prevX = b.x;
        if (Math.abs(g.rollGoalX - b.x) >= 2) {
          b.x = Math.max(minX, Math.min(maxX, b.x + dir * speed * dt));
          g.dir = dir;
        }
        const curSurfY = g.rollFloorBottom
          ? getBottomSnowSurfaceY(b.x)
          : getSnowSurfaceY(b.x, dockTop + dockFlatBottom);
        b.y = curSurfY - b.r;
        const dist = Math.abs(b.x - prevX);
        if (dist > 0.2) {
          rollAndGrowBall(b, dist, g.dir);
          b.y =
            (g.rollFloorBottom
              ? getBottomSnowSurfaceY(b.x)
              : getSnowSurfaceY(b.x, dockTop + dockFlatBottom)) - b.r;
        }

        // If rolling ball hits another snowball on the floor:
        // absorb loose snowball to grow bigger, or bounce/head in the opposite direction if obstacle/claimed
        for (let k = balls.length - 1; k >= 0; k--) {
          const other = balls[k];
          if (other === b) continue;
          if (Math.hypot(other.x - b.x, other.y - b.y) <= b.r + other.r + 3) {
            let inUseByGhost = false;
            for (const og of ghosts) {
              if (og.baseBall === other || og.midBall === other) {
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
              !other._claimedByGhost
            ) {
              // Merge/absorb the loose snowball on the floor to grow bigger!
              const combinedArea = Math.PI * b.r * b.r + Math.PI * other.r * other.r;
              b.r = Math.min(34, Math.sqrt(combinedArea / Math.PI));
              b.y = curSurfY - b.r;
              emitSparks(other.x, other.y, 0, -35, 8, 1.1);
              balls.splice(k, 1);
            } else {
              // Never destroy snowmen or in-use balls; reverse and head in the opposite direction
              const awayDir = b.x <= other.x ? -1 : 1;
              g.rollGoalX = Math.max(minX, Math.min(maxX, b.x + awayDir * 95));
              g.dir = awayDir;
              b.x = Math.max(minX, Math.min(maxX, b.x + awayDir * 6));
            }
          }
        }

        g.x = b.x - g.dir * 14;
        g.y = b.y - 14;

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

        let destX = g.targetX;
        let destY = homeSurfY - b.r;
        let parent = null;

        if (g.stage === "mid" || g.stage === "top") {
          parent =
            g.stage === "top" && g.midBall && balls.indexOf(g.midBall) !== -1
              ? g.midBall
              : g.baseBall;
          if (!parent || balls.indexOf(parent) === -1) {
            b.grabbed = false;
            b.ghostHeld = false;
            g.phase = "leave";
            g.t = 0;
            continue;
          }
          destX = parent.x;
          destY = parent.y - (parent.r * 0.72 + b.r * 0.72);
        }

        const dx = destX - b.x;
        const dy = destY - b.y;
        const dist = Math.hypot(dx, dy);
        const carrySpeed = 240;
        if (dist > 4) {
          const step = Math.min(dist, carrySpeed * dt);
          b.x += (dx / dist) * step;
          b.y += (dy / dist) * step;
          g.dir = dx >= 0 ? 1 : -1;
        } else {
          b.x = destX;
          b.y = destY;
          b.grabbed = false;
          b.ghostHeld = false;

          if (g.stage === "base") {
            g.baseBall = b;
            g.activeBall = null;
            g.stage = g.tiers === 3 ? "mid" : "top";
            g.phase = "wait_snow";
            g.t = 0;
            emitSparks(b.x, b.y + b.r, 0, -30, 5);
          } else {
            b.stackBelow = parent;
            parent.stackAbove = b;
            if (g.stage === "mid") {
              g.midBall = b;
              g.activeBall = null;
              g.stage = "top";
              g.phase = "wait_snow";
              g.t = 0;
              emitSparks(b.x, b.y, 0, -35, 6);
            } else {
              g.activeBall = null;
              emitSparks(b.x, b.y, 0, -40, 8, 1.1);
              g.phase = "leave";
              g.t = 0;
            }
          }
        }
        g.x = b.x - g.dir * 12;
        g.y = b.y - 16;
      } else if (g.phase === "leave") {
        const dur = 0.7;
        const p = Math.min(1, g.t / dur);
        g.y -= 95 * dt;
        g.x += Math.sin(g.t * 8) * 18 * dt;
        g.alpha = Math.max(0, 0.92 * (1 - p));
        if (p >= 1) {
          ghosts.splice(i, 1);
        }
      }
    }

    // Separate overlapping ghosts: if two ghosts bump into each other, split toward opposite sides
    const minGhostDist = 34;
    for (let i = 0; i < ghosts.length; i++) {
      const a = ghosts[i];
      if (a.phase === "leave") continue;
      for (let j = i + 1; j < ghosts.length; j++) {
        const b = ghosts[j];
        if (b.phase === "leave") continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minGhostDist) {
          const nx = dist > 0.01 ? dx / dist : (i % 2 === 0 ? 1 : -1);
          const ny = dist > 0.01 ? dy / dist : 0;
          const push = (minGhostDist - dist) * 0.5;
          a.x -= nx * push;
          a.y -= ny * push * 0.5;
          b.x += nx * push;
          b.y += ny * push * 0.5;

          // Steer their roll goals toward opposite sides so they spread out
          const sideSign = nx >= 0 ? 1 : -1;
          if (a.phase === "roll_snow" || a.phase === "seek_snow") {
            a.rollGoalX -= sideSign * 28 * dt;
          }
          if (b.phase === "roll_snow" || b.phase === "seek_snow") {
            b.rollGoalX += sideSign * 28 * dt;
          }
        }
      }
    }
  }

  function drawGhosts(timeSec) {
    for (const g of ghosts) {
      if (g.alpha <= 0.01) continue;
      const bob = Math.sin(timeSec * 5 + g.targetX) * 2.5;
      bgCtx.save();
      bgCtx.globalAlpha = g.alpha;
      bgCtx.translate(g.x, g.y + bob);

      // Cute translucent white ghost body
      bgCtx.fillStyle = "rgba(244, 246, 250, 0.92)";
      bgCtx.beginPath();
      bgCtx.arc(0, -4, 12, Math.PI, 0, false);
      bgCtx.lineTo(12, 11);
      bgCtx.quadraticCurveTo(8, 15, 4, 11);
      bgCtx.quadraticCurveTo(0, 15, -4, 11);
      bgCtx.quadraticCurveTo(-8, 15, -12, 11);
      bgCtx.closePath();
      bgCtx.fill();

      // Ghost eyes looking toward work
      bgCtx.fillStyle = "#1c1e22";
      const ex = g.dir * 2.2;
      bgCtx.beginPath();
      bgCtx.arc(-3.5 + ex, -4, 1.8, 0, Math.PI * 2);
      bgCtx.arc(3.5 + ex, -4, 1.8, 0, Math.PI * 2);
      bgCtx.fill();

      bgCtx.restore();
    }
  }

  if (ghostBtn) {
    ghostBtn.addEventListener("click", (e) => {
      e.preventDefault();
      if (!snowEnabled) {
        snowEnabled = true;
        if (toggleBtn) {
          toggleBtn.setAttribute("aria-label", "Turn snow off");
          toggleBtn.setAttribute("aria-pressed", "true");
        }
      }
      spawnGhostBuilder();
    });
  }

  buildGrainPattern();
  resizeBg();
  positionDockCanvas();

  window.addEventListener("resize", () => {
    resizeBg();
    positionDockCanvas();
  });

  if (typeof ResizeObserver !== "undefined" && dockEl) {
    new ResizeObserver(positionDockCanvas).observe(dockEl);
  }

  requestAnimationFrame(render);
})();
