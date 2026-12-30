import { box, letters, sun as sunSlot } from './wordmark';
import fragment from './sky.frag?raw';

/** One frame of the scene. `sun` is 'word' when it sits in the wordmark as the "o". */
type Scene = {
  horizon: number;
  sun: 'word' | [x: number, y: number, radius: number];
  day: number;
  word: number;
  /** Overrides for screens where the copy takes the full width and would cover the sun. */
  narrow?: Partial<Scene>;
};

const vertex = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;
const maxRipples = 10;
const maxLights = 6;

const root = document.documentElement;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const smooth = (x: number) => x * x * (3 - 2 * x);
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const ripples: { x: number; y: number; start: number; strength: number }[] = [];
let lights: { element: HTMLElement; pulse: number; glow: number }[] = [];
let horizonY = innerHeight;

/** Drops a ripple on the water. Coordinates are in CSS pixels from the top left of the viewport. */
export function ripple(x: number, y: number, strength = 1) {
  if (reducedMotion.matches || y < horizonY + 4) return;
  ripples.unshift({ x, y, start: performance.now(), strength });
  ripples.length = Math.min(ripples.length, maxRipples);
}

/** Puts a light on the water under each element. Raise `pulse` to make one flare up. */
export function setLights(elements: HTMLElement[]) {
  lights = elements.slice(0, maxLights).map((element) => ({ element, pulse: 0, glow: 0 }));
  return lights;
}

function drawWordmark() {
  const scale = 24;
  const canvas = new OffscreenCanvas(box.width * scale, box.height * scale);
  const context = canvas.getContext('2d')!;
  context.scale(scale, scale);
  context.translate(-box.x, -box.y);
  context.fillStyle = '#fff';
  letters.forEach((letter) => context.fill(new Path2D(letter)));
  return canvas;
}

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(
      gl
        .getAttachedShaders(program)!
        .map((shader) => gl.getShaderInfoLog(shader))
        .join('\n')
    );
  }
  return program;
}

export function startSky(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) return root.classList.add('no-gl');

  const program = createProgram(gl);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawWordmark());
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const u = {
    resolution: uniform('uResolution'),
    time: uniform('uTime'),
    horizon: uniform('uHorizon'),
    day: uniform('uDay'),
    word: uniform('uWord'),
    rise: uniform('uRise'),
    lit: uniform('uLit'),
    sun: uniform('uSun'),
    ripples: uniform('uRipples'),
    lights: uniform('uLights'),
  };

  // each section says how the scene looks while it is on screen, and the scenes blend in between
  let stops: { at: number; scene: Scene }[] = [];
  const measure = () => {
    stops = [...document.querySelectorAll<HTMLElement>('[data-scene]')].flatMap((section) => {
      const top = section.getBoundingClientRect().top + scrollY;
      const scenes: Scene[] = JSON.parse(section.dataset.scene!);
      const length = Math.max(0, section.offsetHeight - innerHeight);
      return scenes.map((scene, index) => ({
        at: top + (scenes.length > 1 ? (length * index) / (scenes.length - 1) : 0),
        scene,
      }));
    });
  };

  const wordRect = () => {
    const width = Math.min(innerWidth * (innerWidth < 700 ? 0.88 : 0.82), 1400);
    return { x: (innerWidth - width) / 2, width, unit: width / box.width };
  };

  const resolve = (scene: Scene) => {
    const { horizon, sun, day, word } = innerWidth < 1100 ? { ...scene, ...scene.narrow } : scene;
    const { x, unit } = wordRect();
    const [sunX, sunY, sunR] =
      sun === 'word'
        ? [
            x + (sunSlot.x - box.x) * unit,
            horizon * innerHeight + (box.y + box.height - sunSlot.y) * unit,
            sunSlot.r * unit,
          ]
        : [sun[0] * innerWidth, sun[1] * innerHeight, sun[2] * Math.min(innerHeight, innerWidth)];
    return [horizon * innerHeight, day, word, sunX, sunY, sunR];
  };

  const target = () => {
    const next = stops.findIndex((stop) => stop.at > scrollY);
    if (next === 0) return resolve(stops[0]!.scene);
    if (next === -1) return resolve(stops.at(-1)!.scene);
    const [a, b] = [stops[next - 1]!, stops[next]!];
    const t = smooth(clamp((scrollY - a.at) / (b.at - a.at)));
    const to = resolve(b.scene);
    return resolve(a.scene).map((value, index) => mix(value, to[index]!, t));
  };

  let quality = Math.min(devicePixelRatio, 1.5);
  let slowFrames = 0;
  const resize = () => {
    canvas.width = Math.round(innerWidth * quality);
    canvas.height = Math.round(innerHeight * quality);
    gl.viewport(0, 0, canvas.width, canvas.height);
    measure();
  };
  resize();

  let now = performance.now();
  const start = now;
  let state = target();

  const draw = (time: number) => {
    const elapsed = time - now;
    now = time;
    const still = reducedMotion.matches;

    // weak GPUs get fewer pixels instead of fewer frames
    slowFrames = elapsed > 26 && elapsed < 400 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
    if (slowFrames > 30 && quality > 0.5) {
      quality = Math.max(0.5, quality * 0.75);
      slowFrames = 0;
      resize();
    }

    const goal = target();
    const ease = still ? 1 : 1 - Math.exp(-Math.min(elapsed, 100) / 110);
    state = state.map((value, index) => mix(value, goal[index]!, ease));
    const [horizon, day, word, sunX, sunY, sunR] = state as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    horizonY = innerHeight - horizon;

    // the first sunrise: the sun comes up from under the horizon and lights the letters
    const intro = still ? 1 : 1 - (1 - clamp((time - start - 250) / 2800)) ** 4;
    const rect = wordRect();
    const q = quality;

    gl.uniform2f(u.resolution, canvas.width, canvas.height);
    gl.uniform1f(u.time, still ? 40 : 40 + (time - start) / 1000);
    gl.uniform1f(u.horizon, horizon * q);
    gl.uniform1f(u.day, day);
    gl.uniform3f(u.word, rect.x * q, rect.width * q, box.height * rect.unit * q);
    gl.uniform1f(u.rise, word);
    gl.uniform1f(u.lit, intro);
    gl.uniform3f(u.sun, sunX * q, mix(horizon - sunR * 1.4, sunY, intro) * q, sunR * q);
    gl.uniform4fv(
      u.ripples,
      Array.from({ length: maxRipples }, (_, index) => {
        const item = ripples[index];
        if (!item) return [0, 0, 99, 0];
        return [item.x * q, (innerHeight - item.y) * q, (time - item.start) / 1000, item.strength];
      }).flat()
    );
    gl.uniform3fv(
      u.lights,
      Array.from({ length: maxLights }, (_, index) => {
        const light = lights[index];
        if (!light) return [0, 0, 0];
        light.pulse *= Math.exp(-elapsed / 700);
        light.glow = mix(light.glow, light.pulse, 1 - Math.exp(-elapsed / 180)); // swells, never flashes
        const { left, top, width, height } = light.element.getBoundingClientRect();
        const y = top + height / 2;
        const visible = clamp((y - horizonY) / 40) * clamp((innerHeight + 60 - y) / 120);
        return [(left + width / 2) * q, (innerHeight - y) * q, visible * (0.6 + light.glow * 0.7)];
      }).flat()
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(draw);
  };

  addEventListener('resize', resize);
  new ResizeObserver(measure).observe(document.body);

  // things that cover the water keep the pointer from touching it
  const covered = ({ target }: Event) =>
    target instanceof Element && target.closest('.letter, .window, .panel, .landing-footer');

  let last = { x: 0, y: 0 };
  addEventListener('pointermove', (event) => {
    const { clientX: x, clientY: y } = event;
    if (covered(event) || Math.hypot(x - last.x, y - last.y) < 70) return;
    last = { x, y };
    ripple(x, y, 0.5);
  });
  addEventListener('pointerdown', (event) => {
    if (!covered(event)) ripple(event.clientX, event.clientY, 1.4);
  });

  root.classList.add('gl');
  requestAnimationFrame(draw);
}
