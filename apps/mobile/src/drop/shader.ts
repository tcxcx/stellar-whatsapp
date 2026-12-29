/** Smooth union of blobs with its gradient, so each pixel walks the blobs once. */
/** Points the surface moves at full strength. The amount has to fit inside what is left. */
export const WOBBLE_POINTS = 6;
export const WAVE_POINTS = 3;
export const SHADER = `
uniform float2 size;
uniform float3 b[7];
uniform float2 c;
uniform float2 note;
uniform float t;
uniform float glow;
uniform float ripple;
uniform float show;
uniform float2 lean;
uniform float2 axis;
uniform float wobble;
uniform float2 wave;
uniform shader art;

float4 main(float2 p) {
  float d = 1e5;
  float2 g = float2(0.0, 1.0);
  for (int i = 0; i < 7; i++) {
    float3 q = b[i];
    if (q.z >= 1.0) {
      float2 v = p - q.xy;
      float l = max(length(v), 0.001);
      float e = l - q.z;
      float h = clamp(0.5 + 0.5 * (d - e) / 40.0, 0.0, 1.0);
      g = mix(g, v / sqrt(l * l + 60.0), h);
      d = mix(d, e, h) - 40.0 * h * (1.0 - h);
    }
  }
  float2 q = p - c;
  float r = length(q);
  float along = dot(q / max(r, 0.001), axis);
  float body = smoothstep(150.0, 80.0, r);
  d -= wobble * (2.0 * along * along - 1.0) * ${WOBBLE_POINTS.toFixed(1)} * body;
  float push = wave.y * exp(-wave.x * 3.0);
  float crest = exp(-pow((r - 20.0 - wave.x * 260.0) / 26.0, 2.0)) * push;
  d -= crest * ${WAVE_POINTS.toFixed(1)};
  float2 l = p / size;
  float3 col = mix(float3(0.105, 0.055, 0.24), float3(0.022, 0.012, 0.055), smoothstep(0.0, 0.42, l.y));
  col = mix(col, float3(0.17, 0.06, 0.46), smoothstep(0.7, 1.15, l.y) * 0.75);
  float skew = r - dot(q, lean) * 0.32;
  float ring = pow(max(0.0, sin(skew * 0.05 - t * 3.2)), 5.0);
  col += float3(0.35, 0.2, 0.8) * ripple * 0.17 * ring * smoothstep(420.0, 90.0, r) * smoothstep(80.0, 130.0, r);
  col += float3(0.42, 0.2, 1.0) * exp(-max(d, 0.0) / 40.0) * (0.24 + glow * 0.3) * show;
  if (d < 1.0 && show > 0.0) {
    float z = clamp(-d / 66.0, 0.0, 1.0);
    float side = pow(1.0 - z, 2.2);
    float3 n = normalize(float3(g * side * 1.25, sqrt(max(0.0, 1.0 - side * side)) + 0.12));
    float2 uv = clamp((p - c) / float2(380.0, 190.0) + 0.5 - n.xy * 0.24, 0.0, 1.0);
    float3 ink = art.eval(uv * note).rgb;
    float3 w = mix(float3(0.56, 0.36, 1.0), float3(0.19, 0.03, 0.58), smoothstep(-0.7, 0.75, n.y + (p.y - c.y) / 200.0));
    w = mix(w, ink * float3(0.6, 0.42, 1.0), 0.3 * z);
    w *= 1.0 - 0.3 * z * smoothstep(34.0, 8.0, abs(p.y - c.y));
    w += float3(0.75, 0.62, 1.0) * pow(side, 3.2) * 0.6;
    w += float3(0.5, 0.3, 1.0) * smoothstep(0.25, 0.95, n.y) * 0.5;
    w += float3(1.0) * pow(max(dot(n, normalize(float3(float2(-0.5, -0.72) + lean * 0.9, 0.62))), 0.0), 42.0) * 0.9;
    w += float3(0.9, 0.8, 1.0) * pow(max(dot(n, normalize(float3(float2(0.6, 0.62) - lean * 0.6, 0.55))), 0.0), 22.0) * 0.32;
    w += float3(0.6, 0.45, 1.0) * side * pow(max(dot(n.xy, lean), 0.0), 2.0) * 0.8;
    w += float3(0.6, 0.5, 1.0) * crest * 0.55;
    float quiet = smoothstep(1.2, 0.75, length((p - c) / float2(100.0, 56.0))) * smoothstep(0.0, 11.0, -d);
    w = mix(w, min(w, float3(0.42, 0.2, 0.86)), quiet);
    col = mix(col, w, smoothstep(1.0, -1.0, d) * show);
  }
  return float4(col, 1.0);
}`;
