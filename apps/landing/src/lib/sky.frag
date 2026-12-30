#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float uTime;
uniform float uHorizon;
uniform float uDay;
uniform vec3 uWord; // left, width, height
uniform float uRise;
uniform float uLit;
uniform vec3 uSun; // x, y, radius
uniform vec4 uRipples[10]; // x, y, age, strength
uniform vec3 uLights[6]; // x, y, brightness
uniform sampler2D uLetters;

out vec4 color;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float fbm(vec2 p) {
  float sum = 0.0, amplitude = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += noise(p) * amplitude;
    p = p * 2.03 + 17.0;
    amplitude *= 0.5;
  }
  return sum;
}

vec3 screen(vec3 a, vec3 b) { return 1.0 - (1.0 - a) * (1.0 - clamp(b, 0.0, 1.0)); }

vec3 gradient(float h, vec3 horizon, vec3 low, vec3 mid, vec3 zenith) {
  vec3 c = mix(horizon, low, smoothstep(0.0, 0.1, h));
  c = mix(c, mid, smoothstep(0.06, 0.36, h));
  return mix(c, zenith, smoothstep(0.3, 0.95, h));
}

vec3 sky(vec2 p, bool stars) {
  float unit = uResolution.y;
  float h = max(p.y - uHorizon, 0.0) / unit;
  float toBlue = smoothstep(0.0, 0.34, uDay);
  float toDawn = smoothstep(0.36, 0.6, uDay);
  float toDay = smoothstep(0.64, 1.0, uDay);

  vec3 c = gradient(h, vec3(0.27, 0.33, 0.40), vec3(0.11, 0.18, 0.25), vec3(0.085, 0.07, 0.125), vec3(0.045, 0.03, 0.06));
  c = mix(c, gradient(h, vec3(0.62, 0.50, 0.50), vec3(0.23, 0.38, 0.47), vec3(0.10, 0.20, 0.29), vec3(0.065, 0.09, 0.15)), toBlue);
  c = mix(c, gradient(h, vec3(0.93, 0.56, 0.42), vec3(0.60, 0.32, 0.36), vec3(0.29, 0.19, 0.32), vec3(0.12, 0.10, 0.20)), toDawn);
  c = mix(c, gradient(h, vec3(1.0, 0.91, 0.86), vec3(0.93, 0.95, 0.94), vec3(0.82, 0.92, 0.94), vec3(0.67, 0.85, 0.90)), toDay);

  vec2 toSun = (p - uSun.xy) / unit;
  float d = length(toSun);
  float sunUp = smoothstep(-uSun.z, uSun.z * 1.5, uSun.y - uHorizon);
  vec3 warm = mix(vec3(1.0, 0.56, 0.42), vec3(1.0, 0.86, 0.74), toDay);
  float glow = exp(-d * 11.0) * 0.5 + exp(-d * 3.2) * 0.26;
  float band = exp(-h * 13.0) * exp(-abs(toSun.x) * 1.9) * 0.62 * smoothstep(0.55, 0.0, uSun.y / unit - uHorizon / unit);

  if (stars) {
    vec2 cell = floor(p / (unit * 0.03));
    vec2 star = (cell + 0.2 + 0.6 * vec2(hash(cell), hash(cell + 9.0))) * unit * 0.03;
    float seed = hash(cell + 31.0);
    float twinkle = 0.65 + 0.35 * sin(uTime * (0.6 + seed) + seed * 40.0);
    float size = unit * mix(0.0006, 0.0016, fract(seed * 57.0));
    c += step(0.66, seed) * smoothstep(size * 1.8, 0.0, length(p - star)) * twinkle
       * smoothstep(0.08, 0.4, h) * (1.0 - smoothstep(0.05, 0.4, uDay)) * 0.85;
  }

  vec2 q = vec2(p.x / unit * 1.3 + uTime * 0.006, h * 9.0);
  float cloud = smoothstep(0.46, 0.8, fbm(q + fbm(q * 0.7) * 0.9)) * smoothstep(0.02, 0.1, h) * smoothstep(0.62, 0.18, h);
  vec3 cloudColor = mix(c * 0.72, mix(c, warm, 0.75), exp(-d * 2.6) * sunUp);
  c = mix(c, mix(cloudColor, vec3(1.0, 0.985, 0.975), toDay * 0.8), cloud * mix(0.55, 0.75, toDay));

  c = screen(c, warm * (glow * mix(0.35, 1.0, sunUp) + band * mix(0.45, 1.0, sunUp)) * mix(1.0, 0.6, toDay));

  return c;
}

// the sun's disc and the letters, drawn over the sky
vec3 shapes(vec3 c, vec2 p) {
  float unit = uResolution.y;
  float toDay = smoothstep(0.64, 1.0, uDay);
  vec2 toSun = (p - uSun.xy) / unit;
  float d = length(toSun);

  vec3 disc = mix(vec3(1.0, 0.90, 0.80), vec3(1.0, 0.55, 0.38), toDay);
  disc = mix(disc, disc * vec3(1.0, 0.86, 0.80), smoothstep(0.3, -0.9, (p.y - uSun.y) / uSun.z));
  float edge = max(1.0, uSun.z * 0.02);
  c = mix(c, disc, smoothstep(uSun.z + edge, uSun.z - edge, d * unit));

  vec2 w = vec2((p.x - uWord.x) / uWord.y, (p.y - uHorizon) / uWord.z + 1.0 - uRise);
  if (uRise > 0.001 && w.x > 0.0 && w.x < 1.0 && w.y > 0.0 && w.y < 1.0) {
    float mask = textureGrad(uLetters, w, vec2(1.0 / uWord.y, 0.0), vec2(0.0, 1.0 / uWord.z)).a;
    float lit = smoothstep(0.0, 0.5, uLit * 1.5 - abs(toSun.x) * unit / uWord.y);
    vec3 night = mix(vec3(0.16, 0.13, 0.20), vec3(0.97, 0.93, 0.96), lit);
    night = mix(night, vec3(1.0, 0.83, 0.74), exp(-d * 7.0) * lit * 0.8);
    c = mix(c, mix(night, vec3(0.13, 0.09, 0.16), toDay), mask);
  }
  return c;
}

void main() {
  vec2 p = gl_FragCoord.xy;
  float unit = uResolution.y;
  float toDay = smoothstep(0.64, 1.0, uDay);
  vec3 c;

  if (p.y >= uHorizon) {
    c = shapes(sky(p, true), p);
  } else {
    float depth = uHorizon - p.y;
    float near = depth / unit;
    float z = 1.0 / (near + 0.035);
    float x = (p.x - uResolution.x * 0.5) / unit;
    // the waves stay where they are and only sway: if they travelled, the sea would slide past the letters
    float swell = 0.5 * sin(noise(vec2(x * z * 0.8, z * 3.0)) * 14.0 + uTime * 0.8);
    float chop = 0.5 * sin(noise(vec2(x * z * 2.2 + 40.0, z * 7.0)) * 14.0 - uTime * 1.2);
    float drift = 0.5 * sin(noise(vec2(x * z * 0.6 + 80.0, z * 5.0)) * 14.0 + uTime * 0.7);
    vec2 bend = vec2(drift * 0.09, swell * 0.2 + chop * 0.14) * depth;

    float crest = 0.0;
    for (int i = 0; i < 10; i++) {
      vec4 r = uRipples[i];
      if (r.z > 5.0) continue;
      vec2 to = (p - r.xy) / unit;
      to.y *= 2.8;
      float ring = length(to) - 0.015 - r.z * 0.13;
      float wave = sin(ring * 240.0) * exp(-ring * ring * 1500.0) * exp(-r.z * 1.2)
                 * smoothstep(0.0, 0.15, r.z) * smoothstep(0.0, 0.02, length(to)) * r.w;
      bend += vec2(0.3, 1.0) * wave * unit * 0.014;
      crest += max(wave, 0.0);
    }

    vec2 mirrored = vec2(p.x + bend.x, uHorizon + max(depth + bend.y, 0.5));
    vec3 reflected = sky(mirrored, false);
    c = reflected;
    // blur the sun and the letters more the deeper they reach, and skip water that can't show them
    if (mirrored.y - depth * 0.1 < max(uSun.y + uSun.z, uHorizon + uWord.z * uRise) + 2.0) {
      c = vec3(0.0);
      for (int i = 0; i < 5; i++) {
        float t = float(i - 2) * 0.5;
        vec2 blur = vec2((i % 2 == 0 ? 0.012 : -0.012) * (1.0 + abs(t)), t * 0.1) * depth;
        c += shapes(reflected, vec2(mirrored.x + blur.x, max(mirrored.y + blur.y, uHorizon + 0.5))) / 5.0;
      }
    }
    vec3 deep = mix(vec3(0.035, 0.03, 0.055), vec3(0.03, 0.09, 0.13), smoothstep(0.0, 0.34, uDay));
    deep = mix(deep, vec3(0.07, 0.12, 0.18), smoothstep(0.36, 0.6, uDay));
    deep = mix(deep, vec3(0.50, 0.74, 0.80), toDay);
    c = mix(c, deep, mix(0.16, 0.86, smoothstep(0.0, 0.5, near)) * mix(1.0, 0.8, toDay));
    // only the crests catch light; darkening the troughs would draw black rings on dark water
    vec3 glint = mix(vec3(0.42, 0.56, 0.64), vec3(1.0, 0.70, 0.55), exp(-abs(p.x - uSun.x) / unit * 2.2));
    c = screen(c, mix(glint, vec3(1.0), toDay) * crest * mix(0.45, 0.5, toDay));

    for (int i = 0; i < 6; i++) {
      vec3 light = uLights[i];
      if (light.z < 0.001) continue;
      vec2 to = (p - light.xy) / unit;
      float away = length(to);
      float lamp = exp(-away * away * 9000.0) * 0.6 + exp(-away * 26.0) * 0.42;
      // the reflection fades in below the light, whole at first and broken up by the waves further down
      float below = max(-to.y, 0.0);
      float width = 0.005 + below * 0.03;
      float sway = to.x + swell * 0.1 * below;
      float streak = exp(-sway * sway / (width * width)) * smoothstep(0.0, 0.03, below) * exp(-below * 8.0)
                   * mix(1.0, smoothstep(-0.7, 0.5, chop + swell * 0.5), smoothstep(0.02, 0.12, below)) * 0.5;
      c = screen(c, vec3(1.0, 0.76, 0.56) * (lamp + streak) * light.z);
    }

    float line = exp(-depth / (unit * 0.0016));
    c = mix(c, screen(c, vec3(1.0, 0.82, 0.74) * exp(-abs(p.x - uSun.x) / unit * 1.6)), line * 0.5 * (1.0 - toDay));
  }

  // dithering, or the dark gradients show bands
  c += (hash(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5) / 90.0;
  color = vec4(c, 1.0);
}
