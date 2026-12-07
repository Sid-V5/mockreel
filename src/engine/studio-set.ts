import * as THREE from 'three';
import type { Device } from './devices';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

/**
 * A glossy studio floor: devices reflected in a third-resolution, mipmapped target,
 * added over the paper with a blur that grows with distance and a fade toward the
 * sweep. Only the devices are reflected, never the paper itself.
 */
const FloorReflectionShader = {
  name: 'FloorReflection',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    strength: { value: 0 },
  },
  vertexShader: `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorld = world.xyz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float strength;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      float r = length(vWorld.xz * vec2(0.8, 1.0));
      float fade = 1.0 - smoothstep(0.4, 2.6, r);
      fade *= smoothstep(-3.3, -2.0, vWorld.z); // gone before the floor curves into the wall
      // Glossy, not mirror: the reflection softens away from the centre. A disc of taps at
      // low mip levels, not one high mip, which would show the mip chain's coarse blocks.
      float soft = smoothstep(0.3, 2.4, r);
      float lod = mix(0.4, 1.6, soft);
      float radius = mix(0.002, 0.022, soft);
      vec2 uv = vUv.xy / vUv.w;
      vec3 c = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float a = float(i) * 2.39996;
        float d = sqrt((float(i) + 0.5) / 12.0) * radius;
        // Clamp each tap: a specular highlight in the linear target would bloom into a glow.
        c += min(textureLod(tDiffuse, uv + vec2(cos(a), sin(a)) * d, lod).rgb, vec3(0.6));
      }
      c /= 12.0;
      gl_FragColor = vec4(c, strength * fade);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

/**
 * The physical studio: a seamless paper sweep (cyclorama), softbox-style
 * lighting, a contrasty environment for metal reflections, and blurred
 * contact shadows. No shadow maps — contact shadows are softer, cheaper
 * and look like real product photography.
 */

/** Floor that curves up into a back wall, extruded along X. */
function sweepGeometry(width = 60, front = 30, back = 3.5, radius = 5, height = 24, segments = 40) {
  const profile: { y: number; z: number; ny: number; nz: number }[] = [];
  profile.push({ y: 0, z: front, ny: 1, nz: 0 });
  profile.push({ y: 0, z: -back, ny: 1, nz: 0 });
  for (let i = 1; i <= segments; i++) {
    const a = (i / segments) * (Math.PI / 2);
    profile.push({
      y: radius - radius * Math.cos(a),
      z: -back - radius * Math.sin(a),
      ny: Math.cos(a),
      nz: Math.sin(a),
    });
  }
  profile.push({ y: height, z: -back - radius, ny: 0, nz: 1 });

  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  for (const p of profile) {
    pos.push(-width / 2, p.y, p.z, width / 2, p.y, p.z);
    nor.push(0, p.ny, p.nz, 0, p.ny, p.nz);
  }
  for (let i = 0; i < profile.length - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

/** Dark room with bright strip softboxes: gives metal crisp, product-shot highlights. */
function studioEnvironment(renderer: THREE.WebGLRenderer) {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(24, 14, 24),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.045, 0.05, 0.06), side: THREE.BackSide }),
  );
  env.add(room);
  const panel = (w: number, h: number, power: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }),
    );
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  // Overhead softbox, graded like a product photographer's: bright at the back, falling
  // off toward the camera, so flat tops (a laptop's deck) catch a gradient, not a white sheet.
  const grad = document.createElement('canvas');
  grad.width = 4;
  grad.height = 128;
  const g = grad.getContext('2d')!;
  const fill = g.createLinearGradient(0, 0, 0, 128);
  fill.addColorStop(0, '#fff');
  fill.addColorStop(0.45, '#9a9a9a');
  fill.addColorStop(1, '#141414');
  g.fillStyle = fill;
  g.fillRect(0, 0, 4, 128);
  const gradTex = new THREE.CanvasTexture(grad);
  const top = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 6.5),
    new THREE.MeshBasicMaterial({ map: gradTex, color: new THREE.Color(2.4, 2.4, 2.4), side: THREE.DoubleSide }),
  );
  top.position.set(-2.1, 6.5, -0.8);
  top.rotation.x = Math.PI / 2; // facing down; texture v runs back (bright) to front (dim)
  env.add(top);
  panel(3.6, 8, 3.4, -6, 2.4, 2.0); // left strip
  panel(1.35, 10, 3.8, 6, 1.2, -2.0); // right strip
  panel(8, 1.8, 1.25, 1.4, 0.4, 8); // low front bounce card
  panel(7.5, 3, 2.5, -2.8, 3.0, -7); // kicker behind
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(env, 0.02).texture;
  pmrem.dispose();
  gradTex.dispose();
  env.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });
  return tex;
}

export class ContactShadows {
  readonly group = new THREE.Group();
  private rt: THREE.WebGLRenderTarget;
  private rtBlur: THREE.WebGLRenderTarget;
  private contact: THREE.WebGLRenderTarget;
  private cam: THREE.OrthographicCamera;
  private casters: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshDepthMaterial>;
  private transform = new THREE.Matrix4();
  private previous = new THREE.Matrix4();
  private hBlur: THREE.ShaderMaterial;
  private vBlur: THREE.ShaderMaterial;
  private blurPlane: THREE.Mesh;
  readonly plane: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  constructor(
    readonly width = 10,
    readonly depthSize = 10,
    readonly height = 2.6,
    resolution = 512,
  ) {
    this.rt = new THREE.WebGLRenderTarget(resolution, resolution);
    this.rt.texture.generateMipmaps = false;
    this.rtBlur = new THREE.WebGLRenderTarget(resolution, resolution, { depthBuffer: false });
    this.contact = this.rtBlur.clone();
    this.rtBlur.texture.generateMipmaps = false;

    const geo = new THREE.PlaneGeometry(width, depthSize).rotateX(Math.PI / 2);
    this.plane = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ map: this.rt.texture, transparent: true, depthWrite: false, opacity: 0.85 }),
    );
    // A narrow core anchors grounded devices. Raised devices should only cast a soft penumbra.
    this.plane.material.onBeforeCompile = (shader) => {
      shader.uniforms.contactMap = { value: this.contact.texture };
      shader.fragmentShader = 'uniform sampler2D contactMap;\n' + shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
         float core = texture2D(contactMap, vMapUv).a;
         float contact = smoothstep(0.66, 1.0, core) * core;
         diffuseColor.a = opacity * (1.0 - (1.0 - 0.70 * sampledDiffuseColor.a) * (1.0 - 0.86 * contact));`,
      );
    };
    this.plane.renderOrder = 1;
    this.plane.scale.y = -1;
    this.group.add(this.plane);

    this.blurPlane = new THREE.Mesh(geo);
    this.blurPlane.visible = false;
    this.group.add(this.blurPlane);

    this.cam = new THREE.OrthographicCamera(-width / 2, width / 2, depthSize / 2, -depthSize / 2, 0, height);
    this.cam.rotation.x = Math.PI / 2;
    this.cam.position.y = -0.08; // Include the underside of a base resting on the paper.
    this.group.add(this.cam);

    const depth = new THREE.MeshDepthMaterial();
    depth.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        'gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );',
        'gl_FragColor = vec4( vec3( 0.0 ), pow( 1.0 - fragCoordZ, 2.6 ) * 1.35 );',
      );
    };
    // At shadow resolution the blurred silhouette only needs the rigid case and lid.
    // Two devices with two rigid parts each fit in a single depth draw.
    this.casters = new THREE.InstancedMesh(new THREE.BoxGeometry(), depth, 4);
    this.casters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.casters.frustumCulled = false;
    this.invalidate();

    this.hBlur = new THREE.ShaderMaterial(HorizontalBlurShader);
    this.hBlur.depthTest = false;
    this.vBlur = new THREE.ShaderMaterial(VerticalBlurShader);
    this.vBlur.depthTest = false;
  }

  set opacity(v: number) {
    this.plane.material.opacity = v;
  }

  invalidate() {
    this.casters.count = 0;
  }

  compile(renderer: THREE.WebGLRenderer): Promise<unknown> {
    const blur = new THREE.Group();
    blur.add(new THREE.Mesh(this.blurPlane.geometry, this.hBlur), new THREE.Mesh(this.blurPlane.geometry, this.vBlur));
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    const done = Promise.all([renderer.compileAsync(this.casters, this.cam), renderer.compileAsync(blur, this.cam)]);
    renderer.setRenderTarget(prev);
    return done;
  }

  private blur(renderer: THREE.WebGLRenderer, amount: number, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget) {
    this.blurPlane.visible = true;
    this.blurPlane.material = this.hBlur;
    this.hBlur.uniforms.tDiffuse.value = input.texture;
    this.hBlur.uniforms.h.value = amount / 256;
    renderer.setRenderTarget(this.rtBlur);
    renderer.render(this.blurPlane, this.cam);
    this.blurPlane.material = this.vBlur;
    this.vBlur.uniforms.tDiffuse.value = this.rtBlur.texture;
    this.vBlur.uniforms.v.value = amount / 256;
    renderer.setRenderTarget(output);
    renderer.render(this.blurPlane, this.cam);
    this.blurPlane.visible = false;
  }

  update(renderer: THREE.WebGLRenderer, devices: readonly Device[]) {
    let count = 0;
    let moved = false;
    for (const device of devices) {
      for (const part of device.framingParts) {
        part.node.updateWorldMatrix(true, false);
        this.transform.multiplyMatrices(part.node.matrixWorld, part.unitToBox);
        // Instance data is float32, so compare at upload precision.
        for (let i = 0; i < 16; i++) this.transform.elements[i] = Math.fround(this.transform.elements[i]);
        this.casters.getMatrixAt(count, this.previous);
        if (!this.previous.equals(this.transform)) {
          this.casters.setMatrixAt(count, this.transform);
          moved = true;
        }
        count++;
      }
    }
    if (!moved && count === this.casters.count) return;
    this.casters.count = count;
    this.casters.instanceMatrix.needsUpdate = true;
    const prevTarget = renderer.getRenderTarget();
    const prevAlpha = renderer.getClearAlpha();
    renderer.setClearAlpha(0);
    this.cam.updateWorldMatrix(true, false);
    renderer.setRenderTarget(this.rt);
    renderer.render(this.casters, this.cam);
    this.blur(renderer, 0.46, this.rt, this.contact);
    this.blur(renderer, 3.6, this.contact, this.rt);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearAlpha(prevAlpha);
  }

  dispose() {
    this.rt.dispose();
    this.rtBlur.dispose();
    this.contact.dispose();
    this.plane.geometry.dispose();
    this.plane.material.dispose();
    this.casters.geometry.dispose();
    this.casters.material.dispose();
    this.casters.dispose();
    this.hBlur.dispose();
    this.vBlur.dispose();
  }
}

/** Matte paper only needs the broad illumination of the floor card and wall wash. */
function paperMaterial() {
  const paper = new THREE.MeshBasicMaterial({ dithering: true });
  paper.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 vPaper;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n vPaper = position;',
    );
    shader.fragmentShader = 'varying vec3 vPaper;\n' + shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `vec2 floorCard = (vPaper.xz + vec2(1.3, 1.0)) * vec2(0.24, 0.27);
       vec2 wallCard = (vPaper.xy - vec2(-2.2, 2.6)) * vec2(0.23, 0.32);
       float pool = mix(exp2(-dot(floorCard, floorCard)), exp2(-dot(wallCard, wallCard)),
                        (1.0 - smoothstep(-8.0, -3.5, vPaper.z)));
       outgoingLight = outgoingLight * (0.68 + 1.46 * pool) + vec3(0.006 + 0.046 * pool);
       #include <opaque_fragment>`,
    );
  };
  return paper;
}

export class StudioSet {
  readonly sweep: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  readonly shadows: ContactShadows;
  grounded = true;
  readonly environment: THREE.Texture;
  private floor: Reflector | null = null;
  private fill = new THREE.DirectionalLight('#eaf0ff');
  private rim = new THREE.DirectionalLight('#f5f8ff');

  constructor(
    readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    shadowResolution = 512,
    reflections = true,
  ) {
    this.shadows = new ContactShadows(10, 10, 2.6, shadowResolution);
    this.environment = studioEnvironment(renderer);
    scene.environment = this.environment;
    scene.environmentIntensity = 1;

    this.sweep = new THREE.Mesh(sweepGeometry(), paperMaterial());
    scene.add(this.sweep);

    this.shadows.group.position.y = 0.002;
    scene.add(this.shadows.group);

    if (reflections) {
      const floor = new Reflector(new THREE.PlaneGeometry(12, 9), {
        textureWidth: 512,
        textureHeight: 512,
        multisample: 0,
        clipBias: 0.002,
        shader: FloorReflectionShader,
      });
      const rt = floor.getRenderTarget();
      rt.texture.generateMipmaps = true;
      rt.texture.minFilter = THREE.LinearMipmapLinearFilter;
      const mat = floor.material as THREE.ShaderMaterial;
      mat.transparent = true;
      mat.blending = THREE.AdditiveBlending;
      mat.depthWrite = false;
      // Reflector derives its mirror normal from the object's +Z axis.
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(0, 0.001, 0.5);
      floor.renderOrder = 0;
      // Reflect the devices only: hide the paper and the shadow while the mirror renders.
      const render = floor.onBeforeRender.bind(floor);
      floor.onBeforeRender = (r, s, c, g, m, gr) => {
        const paper = this.sweep.visible;
        const backdrop = s.background;
        s.background = null;
        this.sweep.visible = false;
        this.shadows.group.visible = false;
        render(r, s, c, g, m, gr);
        s.background = backdrop;
        this.sweep.visible = paper;
        this.shadows.group.visible = true;
      };
      floor.visible = false;
      scene.add(floor);
      this.floor = floor;
    }

    // Keep the direct key on the device; the paper has its own broad wash.
    const key = new THREE.SpotLight('#fff6ed', 3.9, 0, 0.76, 1, 0);
    // From the side, not the front: its mirror angle off a flat deck stays away from the
    // camera, so a laptop's top reads as brushed metal instead of a white sheet.
    key.position.set(-8, 9, 2.5);
    key.target.position.set(0.4, 0.6, -1.2);
    const fill = this.fill;
    fill.position.set(6, 2.5, 8);
    // High behind: it outlines edges without mirroring off flat tops into the lens.
    const rim = this.rim;
    rim.position.set(6, 7.5, -4);
    const sky = new THREE.HemisphereLight('#edf2ff', '#806e62', 0.24);
    scene.add(key, key.target, fill, rim, sky);
  }

  /** The reflection target follows the canvas at a third of its size: it's blurred anyway. */
  setSize(width: number, height: number) {
    this.floor?.getRenderTarget().setSize(Math.max(2, Math.round(width / 3)), Math.max(2, Math.round(height / 3)));
  }

  /**
   * Compiles the materials as the mirror pass draws them (into a linear target, no tone
   * mapping), which differs from the canvas pass, so the first glossy frame doesn't stall.
   */
  compileReflection(renderer: THREE.WebGLRenderer, root: THREE.Object3D, camera: THREE.Camera): Promise<unknown> {
    if (!this.floor) return Promise.resolve();
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.floor.getRenderTarget());
    const done = renderer.compileAsync(root, camera, this.scene);
    renderer.setRenderTarget(prev);
    return done;
  }

  setPaper(color: string | null, gloss = 0) {
    if (this.floor) {
      this.floor.visible = color !== null && gloss > 0;
      (this.floor.material as THREE.ShaderMaterial).uniforms.strength.value = gloss;
    }
    this.sweep.visible = color !== null;
    const paper = this.sweep.material.color;
    if (color) paper.set(color);
    const luminance = color ? 0.2126 * paper.r + 0.7152 * paper.g + 0.0722 * paper.b : 0;
    const light = THREE.MathUtils.smoothstep(luminance, 0.04, 0.6);
    this.fill.intensity = 0.28 + 0.24 * light;
    this.rim.intensity = 1.85 - 0.70 * light;
    this.shadows.opacity = color === null ? 0.72 : 0.94 - 0.12 * light;
  }

  update(renderer: THREE.WebGLRenderer, devices: readonly Device[]) {
    this.shadows.group.visible = this.grounded;
    if (this.grounded) this.shadows.update(renderer, devices);
  }

  dispose() {
    this.sweep.geometry.dispose();
    this.sweep.material.dispose();
    this.shadows.dispose();
    this.floor?.dispose();
    this.environment.dispose();
  }
}
