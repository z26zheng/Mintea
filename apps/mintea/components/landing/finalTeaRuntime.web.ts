import { createSteam, steamHeight, steamWidth } from './teaSteam';
import { contactPoint, dropAt, impact, rimAngle, rimLight, rippleAt, teaSurface } from './teaSurface';

export type TeaAnimation = {
  play(): void;
  pause(): void;
  ripple(u?: number, v?: number): void;
  highlight(u?: number): void;
  dispose(): void;
};
type Light = CanvasRenderingContext2D;
type Point = { x: number; y: number };
type Touch = { point: Point; time: number };

const tau = 2 * Math.PI;
const crop = .33 * 1672; // The canvas spans the right 67% of the photo.
const cycle = 10.5;

function drawDrop(ctx: Light, age: number) {
  const drop = dropAt(age);
  if (!drop) return;
  const { x, y, radius } = drop;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(radius, radius * (1 + Math.min(.3, Math.abs(age + .84) * .34)));
  const body = ctx.createRadialGradient(-.32, -.4, .06, 0, 0, 1);
  body.addColorStop(0, '#fffde6');
  body.addColorStop(.25, '#ffc770a6');
  body.addColorStop(.7, '#291302b3');
  body.addColorStop(1, '#ffebad');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, tau);
  ctx.fill();
  ctx.restore();
}

function drawRipples(ctx: Light, pool: Path2D, point: Point, age: number) {
  if (age <= 0 || age > 2.22) return;
  ctx.save();
  ctx.clip(pool, 'evenodd');
  ctx.translate(point.x, point.y);
  ctx.scale(1, teaSurface.aspect);
  for (let i = 0; i < 3; i++) {
    const ring = rippleAt(age, i);
    if (!ring) continue;
    const { radius, strength } = ring;
    // A dark trough and a sun-facing crest. Break the bright line at the
    // sides, where the wave reflects the shaded table instead of the sky.
    const light = ctx.createLinearGradient(-radius, -radius, radius, radius);
    light.addColorStop(0, '#fffde3');
    light.addColorStop(.34, '#ffdd80a6');
    light.addColorStop(.51, '#210e0066');
    light.addColorStop(.8, '#fff0ad');
    light.addColorStop(1, '#fff5d2');
    ctx.globalAlpha = strength;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, tau);
    ctx.strokeStyle = '#3b170361';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, radius + 3, 0, tau);
    ctx.strokeStyle = light;
    ctx.lineWidth = 3.5;
    ctx.stroke();
  }
  ctx.restore();
}

function glint(ctx: Light, x: number, y: number, intensity: number, angle: number) {
  if (intensity < .01) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = intensity;
  const sun = ctx.createRadialGradient(0, 0, 0, 0, 0, 64);
  sun.addColorStop(0, '#fff');
  sun.addColorStop(.06, '#fffbe6ed');
  sun.addColorStop(.22, '#ffd78680');
  sun.addColorStop(1, '#ffb43000');
  ctx.fillStyle = sun;
  ctx.fillRect(-64, -64, 128, 128);
  ctx.scale(1.75, .065);
  ctx.fillRect(-64, -64, 128, 128);
  ctx.restore();
}

// Each rib sends its own sliver of sunlight through the base of the cup.
// Keep their origins fixed on the saucer while the light moves across them.
function drawCaustics(ctx: Light, seconds: number, touches: Touch[]) {
  ctx.save();
  ctx.translate(1112, 605);
  ctx.scale(1, .62);
  const sun = ctx.createLinearGradient(165, 0, 575, 0);
  sun.addColorStop(0, '#ffca5200');
  sun.addColorStop(.2, '#ffe9a5');
  sun.addColorStop(.55, '#fbb23383');
  sun.addColorStop(1, '#ffc95400');
  ctx.fillStyle = sun;
  ctx.rotate(.27);
  for (let i = 0; i < 15; i++) {
    ctx.rotate(.095);
    const brightness = .5 + .5 * Math.sin(i * .62 - seconds * 1.75);
    const angle = .27 + (i + 1) * .095;
    let sparkle = rimLight(impact, seconds % cycle - 1.52, angle);
    for (const touch of touches) {
      sparkle = Math.max(sparkle, rimLight(touch.point, seconds - touch.time, angle));
    }
    ctx.globalAlpha = .16 * brightness ** 3 + .37 * sparkle;
    ctx.beginPath();
    ctx.moveTo(165, 0);
    ctx.quadraticCurveTo(256, -6, 575, -13);
    ctx.lineTo(575, 14);
    ctx.quadraticCurveTo(258, 6, 165, 0);
    ctx.fill();
  }
  ctx.restore();
}

function lightOnRim(ctx: Light, angle: number, strength: number) {
  glint(ctx, 1122 + 293 * Math.cos(angle), 287 + 156 * Math.sin(angle),
    strength, -Math.atan(.53 / Math.tan(angle)));
}

function drawLight(ctx: Light, seconds: number, touches: Touch[], reflection: number, brightness: number) {
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  drawCaustics(ctx, seconds, touches);
  // Sweep around the front half of the rolled glass lip, then catch
  // individual facets on the handle and the saucer.
  const phase = seconds % cycle;
  const arc = Math.min(phase / 3.4, 1);
  lightOnRim(ctx, Math.PI * (.94 - .83 * arc), (1 - brightness) * .96 * Math.sin(arc * Math.PI));
  lightOnRim(ctx, reflection, brightness * .88);
  glint(ctx, 1459, 333, .86 * Math.exp(-4 * (phase - 3.25) ** 2), -.48);
  glint(ctx, 875, 582, .69 * Math.exp(-4 * (phase - 5.45) ** 2), .07);
  glint(ctx, 1268, 661, .72 * Math.exp(-5 * (phase - 7.6) ** 2), -.65);
  ctx.fillStyle = '#fff2c7';
  for (let i = 0; i < 24; i++) {
    const depth = (i * .38197) % 1;
    const time = (i * .617 + seconds * (.043 + depth * .04)) % 1;
    const x = 598 + (i * 233) % 820 + 74 * time + 13 * Math.sin(i + time * tau);
    const y = 358 - time * 355 + Math.sin(time * 8 + i) * 16;
    ctx.globalAlpha = (.16 + depth * .46) * Math.sin(Math.PI * time) ** 2;
    ctx.beginPath();
    ctx.arc(x, y, 1 + depth * 1.55, 0, tau);
    ctx.fill();
  }
  ctx.restore();
}

/** No copy of the photograph or full-screen render target. The only
 * offscreen buffer holds the translucent steam above the cup. */
export function createTeaAnimation(canvas: HTMLCanvasElement): TeaAnimation | null {
  if (typeof ResizeObserver !== 'function' || typeof Path2D !== 'function') return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const mist = canvas.ownerDocument.createElement('canvas');
  mist.width = steamWidth;
  mist.height = steamHeight;
  const air = mist.getContext('2d');
  if (!air) return null;
  const vapour = air.createImageData(steamWidth, steamHeight);
  const fill = createSteam(vapour.data);
  const pool = new Path2D(
    'M861 337C876 158 1354 154 1378 337C1319 469 925 469 861 337Z' +
    'M896 342Q949 286 1014 316Q1017 259 1086 240Q1102 270 1052 325Q1129 310 1174 369' +
    'Q1110 392 1052 361Q1020 399 1009 357Q942 372 896 342Z',
  );
  let seconds = 0;
  let last: number | undefined;
  let frame = 0;
  const touches: Touch[] = [];
  let disposed = false;
  let target: number | undefined;
  let reflection = 0;
  let brightness = 0;
  let lastSteam = -1;

  function paint(context: Light, steam: Light) {
    context.clearRect(crop, 0, 1672 - crop, 941);
    const age = seconds % cycle - 1.52;
    drawRipples(context, pool, impact, age);
    while (touches.length && seconds - touches[0]!.time > 2.22) touches.shift();
    for (const touch of touches) drawRipples(context, pool, touch.point, seconds - touch.time);
    drawDrop(context, age);
    drawLight(context, seconds, touches, reflection, brightness);
    // The mist moves slowly. Reuse its last frame during fast ripples
    // and pointer movement instead of recalculating it at display speed.
    if (seconds - lastSteam >= .04) {
      fill(seconds);
      steam.putImageData(vapour, 0, 0);
      lastSteam = seconds;
    }
    context.drawImage(mist, 719, -26, 687, 342);
  }

  const tick = (now: number) => {
    const delta = last === undefined ? 0 : now - last;
    const age = seconds % cycle - 1.52;
    // Idle steam needs fewer frames than a falling bead of water.
    const tracking = target === undefined ? brightness > .01 : brightness < .99 || Math.abs(target - reflection) > .005;
    if (last === undefined || delta >= (tracking || touches.length || (age >= -.9 && age < 1) ? 16 : 41)) {
      const elapsed = Math.min(.08, delta / 1000);
      seconds += elapsed;
      const ease = 1 - Math.exp(-elapsed * 15);
      brightness += ((target === undefined ? 0 : 1) - brightness) * ease;
      if (target !== undefined) reflection += (target - reflection) * ease;
      last = now;
      paint(ctx, air);
    }
    frame = requestAnimationFrame(tick);
  };
  const pause = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    last = undefined;
    target = undefined;
  };
  let backingWidth = 0;
  const size = () => {
    const width = Math.round(Math.min(1120, canvas.clientWidth * (window.devicePixelRatio || 1)));
    if (!width || disposed || width === backingWidth) return;
    backingWidth = width;
    canvas.width = width;
    canvas.height = Math.round(width * 941 / (1672 - crop));
    const scale = width / (1672 - crop);
    ctx.setTransform(scale, 0, 0, canvas.height / 941, -crop * scale, 0);
    paint(ctx, air);
  };
  size();
  const resize = new ResizeObserver(size);
  resize.observe(canvas);

  return {
    play() {
      if (!frame && !disposed) frame = requestAnimationFrame(tick);
    },
    pause,
    highlight(u) {
      target = u === undefined ? undefined : rimAngle(u);
      if (target !== undefined && brightness < .01) reflection = target;
    },
    ripple(u, v) {
      // Let neighbouring taps overlap, with a fixed bound on draw work.
      if (touches.length === 3) touches.shift();
      touches.push({ point: contactPoint(u, v), time: seconds });
    },
    dispose() {
      disposed = true;
      pause();
      resize.disconnect();
    },
  };
}
