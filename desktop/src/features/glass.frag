precision highp float;
uniform vec2 size;
uniform float radius;
uniform float strength;
uniform sampler2D wallpaper;
uniform float textureAlpha;

void main() {
  vec2 p = gl_FragCoord.xy - 0.5 * size;
  vec2 q = abs(p) - size * 0.5 + radius;
  float inset = radius - length(max(q, vec2(0.0))) - min(max(q.x, q.y), 0.0);
  float edge = 1.0 - smoothstep(0.0, min(22.0, size.y * 0.42), inset);
  vec2 normal = normalize(max(q, vec2(0.001))) * sign(p);
  float light = dot(normal, vec2(-0.49, 0.87));
  float specular = pow(abs(light), 4.0);
  float rim = (1.0 - smoothstep(0.5, 2.4, inset)) * (0.18 + 0.64 * specular);
  float lens = edge * (1.0 - edge) * strength;
  vec2 uv = (gl_FragCoord.xy - 55.0 * lens * normal) / size;
  vec4 sampleColor = texture2D(wallpaper, uv);
  float amount = textureAlpha * sampleColor.a * lens * 2.3;
  float gleam = rim + (0.06 + 0.29 * specular) * lens + max(0.0, light) * edge * 0.075;
  float alpha = min(1.0, amount + gleam);
  vec3 color = (sampleColor.rgb * amount + vec3(gleam)) / max(alpha, 0.001);
  gl_FragColor = vec4(color, alpha * smoothstep(0.0, 0.8, inset));
}
