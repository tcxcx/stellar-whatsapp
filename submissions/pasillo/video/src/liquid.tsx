import React from 'react';
import { AbsoluteFill } from 'remotion';

const quad = `#version 300 es
in vec2 p; out vec2 uv; void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
const blur = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D t; uniform vec2 d;
void main(){vec4 s=vec4(0.);float w=0.;for(int i=-14;i<=14;i++){float x=float(i)/14.*2.6;float g=exp(-.5*x*x);s+=texture(t,uv+d*x)*g;w+=g;}o=s/w;}`;
/** Red is the body of the liquid. Colours follow the drop in the app: violet core, pink rim, one bright highlight. */
const shade = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D near, far; uniform float time, cut, glow, depth;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*noise(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.5;}return s;}
float flow(vec2 u){vec2 q=u*vec2(3.2,1.8);float a=fbm(q+vec2(time*.25,-time*.4));return fbm(q*1.1+a*2.6+vec2(0.,time*.5));}
float dome(vec2 u){return texture(far,u).r;}
float height(vec2 u){float body=clamp((texture(near,u).r-cut)/(1.-cut),0.,1.);return sqrt(body)*.035+flow(u)*.22*depth;}
void main(){
 float m=texture(near,uv).r,w=dome(uv);
 float edge=fwidth(m)*1.2+.012;float a=smoothstep(cut-edge,cut+edge,m);
 vec2 e=vec2(1./960.,1./540.),q=e*5.;
 vec2 fine=vec2(height(uv+vec2(e.x,0.))-height(uv-vec2(e.x,0.)),height(uv+vec2(0.,e.y))-height(uv-vec2(0.,e.y)))*40.;
 vec2 wide=vec2(dome(uv+vec2(q.x,0.))-dome(uv-vec2(q.x,0.)),dome(uv+vec2(0.,q.y))-dome(uv-vec2(0.,q.y)))*9.5;
 vec3 n=normalize(vec3(-(fine+wide),1.));
 float core=smoothstep(.42,.95,w),rim=pow(1.-clamp((m-cut)/(1.-cut),0.,1.),1.6);
 float up=n.y*.5+.5;
 vec3 deep=mix(vec3(.17,.02,.62),vec3(.31,.05,.92),up);
 vec3 c=mix(vec3(.66,.30,1.),deep,core);
 c=mix(c,vec3(1.,.62,1.),rim*.9);
 c+=vec3(.62,.30,1.)*pow(up,5.)*.75*(1.-core*.55);
 c*=.80+.34*clamp(dot(n,normalize(vec3(-.35,.75,.55))),0.,1.);
 float hot=pow(clamp(dot(n,normalize(vec3(-.52,.62,.59))),0.,1.),34.);
 c=mix(c,vec3(1.,.95,1.),hot*.92*(1.-depth*.35));
 c+=vec3(1.,.45,.95)*pow(clamp(dot(n,normalize(vec3(.55,-.62,.56))),0.,1.),9.)*.34;
 vec2 g2=fine*depth;c+=vec3(.75,.42,1.)*clamp(g2.y*.55+.02,0.,1.)*depth*1.3+vec3(1.,.8,1.)*pow(clamp(g2.y-g2.x*.5,0.,1.),2.)*depth*.9;
 c*=1.-.35*depth*clamp(-g2.y,0.,1.);
 float g=clamp(w*glow,0.,1.)*(1.-a);
 o=vec4(min(c,1.)*a+vec3(.42,.12,1.)*g,a+g*.55);
}`;

type Draw = (c: CanvasRenderingContext2D) => void;
type Props = {
  draw: Draw;
  time: number;
  soft?: number;
  cut?: number;
  glow?: number;
  depth?: number;
  style?: React.CSSProperties;
};

const build = (canvas: HTMLCanvasElement) => {
  const gl = canvas.getContext('webgl2', {
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    alpha: true,
    antialias: false,
  });
  if (!gl || !gl.getExtension('EXT_color_buffer_float'))
    throw new Error('The liquid needs WebGL 2 with float targets');
  const program = (frag: string) => {
    const p = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, quad],
      [gl.FRAGMENT_SHADER, frag],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    return p;
  };
  const texture = () => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const target = (w: number, h: number) => {
    const t = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const f = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  };
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const mask = document.createElement('canvas');
  mask.width = 1920;
  mask.height = 1080;
  return {
    gl,
    blurring: program(blur),
    shading: program(shade),
    source: texture(),
    a: target(1920, 1080),
    b: target(1920, 1080),
    c: target(480, 270),
    d: target(480, 270),
    ctx: mask.getContext('2d')!,
  };
};

/** Anything drawn white on the mask becomes one body of glossy liquid. Shapes that touch fuse. */
export const Liquid: React.FC<Props> = ({
  draw,
  time,
  soft = 7,
  cut = 0.42,
  glow = 1.1,
  depth = 1,
  style,
}) => {
  const ref = React.useRef<HTMLCanvasElement>(null);
  const kit = React.useRef<ReturnType<typeof build> | null>(null);
  React.useLayoutEffect(() => {
    const k = (kit.current ??= build(ref.current!));
    const { gl, ctx } = k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 1920, 1080);
    draw(ctx);
    gl.bindTexture(gl.TEXTURE_2D, k.source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ctx.canvas);
    gl.useProgram(k.blurring);
    const pass = (
      from: WebGLTexture,
      to: { f: WebGLFramebuffer; w: number; h: number },
      x: number,
      y: number
    ) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.f);
      gl.viewport(0, 0, to.w, to.h);
      gl.bindTexture(gl.TEXTURE_2D, from);
      gl.uniform2f(gl.getUniformLocation(k.blurring, 'd'), x / 1920, y / 1080);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    pass(k.source, k.a, soft, 0);
    pass(k.a.t, k.b, 0, soft);
    pass(k.b.t, k.c, 46, 0);
    pass(k.c.t, k.d, 0, 46);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, 3840, 2160);
    gl.useProgram(k.shading);
    const u = (n: string) => gl.getUniformLocation(k.shading, n);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, k.d.t);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, k.b.t);
    gl.uniform1i(u('near'), 0);
    gl.uniform1i(u('far'), 1);
    gl.uniform1f(u('time'), time);
    gl.uniform1f(u('cut'), cut);
    gl.uniform1f(u('glow'), glow);
    gl.uniform1f(u('depth'), depth);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  });
  return (
    <AbsoluteFill style={style}>
      <canvas ref={ref} width={3840} height={2160} style={{ width: '100%', height: '100%' }} />
    </AbsoluteFill>
  );
};
