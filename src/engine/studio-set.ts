import * as THREE from 'three';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';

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
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.06, 0.06), side: THREE.BackSide }),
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
  panel(12, 5, 2.6, 0, 6.5, 1.5); // overhead softbox
  panel(1.4, 8, 3.2, -7, 1.5, 2); // left strip
  panel(1.4, 8, 2.2, 7, 1.5, -1.5); // right strip
  panel(8, 2.2, 0.9, 0, 0.2, 9); // low front bounce card
  panel(3, 3, 1.4, -3, 2, -8); // kicker behind
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(env, 0.02).texture;
  pmrem.dispose();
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
  private cam: THREE.OrthographicCamera;
  private depth: THREE.MeshDepthMaterial;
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
    this.rtBlur = new THREE.WebGLRenderTarget(resolution, resolution);
    this.rtBlur.texture.generateMipmaps = false;

    const geo = new THREE.PlaneGeometry(width, depthSize).rotateX(Math.PI / 2);
    this.plane = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ map: this.rt.texture, transparent: true, depthWrite: false, opacity: 0.85 }),
    );
    this.plane.renderOrder = 1;
    this.plane.scale.y = -1;
    this.group.add(this.plane);

    this.blurPlane = new THREE.Mesh(geo);
    this.blurPlane.visible = false;
    this.group.add(this.blurPlane);

    this.cam = new THREE.OrthographicCamera(-width / 2, width / 2, depthSize / 2, -depthSize / 2, 0, height);
    this.cam.rotation.x = Math.PI / 2;
    this.group.add(this.cam);

    this.depth = new THREE.MeshDepthMaterial();
    this.depth.userData.darkness = { value: 1.6 };
    this.depth.onBeforeCompile = (shader) => {
      shader.uniforms.darkness = this.depth.userData.darkness;
      shader.fragmentShader = `uniform float darkness;\n${shader.fragmentShader.replace(
        'gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );',
        'gl_FragColor = vec4( vec3( 0.0 ), ( 1.0 - fragCoordZ ) * darkness );',
      )}`;
    };
    this.depth.depthTest = false;
    this.depth.depthWrite = false;

    this.hBlur = new THREE.ShaderMaterial(HorizontalBlurShader);
    this.hBlur.depthTest = false;
    this.vBlur = new THREE.ShaderMaterial(VerticalBlurShader);
    this.vBlur.depthTest = false;
  }

  set opacity(v: number) {
    this.plane.material.opacity = v;
  }

  /**
   * Compile this pass's shaders in parallel. They aren't in the scene graph (an override
   * material and two blur passes), so `compileAsync(scene)` misses them and the first
   * frame would block on them. Variants must match the real pass: it renders into a
   * target (linear output, no tone mapping), with the scene's lights for the depth pass
   * and none for the blurs, and once per kind of geometry the casters use.
   */
  compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Promise<unknown> {
    const depth = new THREE.Group();
    const seen = new Set<string>();
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m === this.plane || m === this.blurPlane) return;
      const instanced = (m as unknown as THREE.InstancedMesh).isInstancedMesh === true;
      if (m.type !== 'Mesh' && !instanced) return;
      const g = m.geometry;
      const key = `${m.type}|${Object.keys(g.attributes).sort()}|${Object.keys(g.morphAttributes).sort()}`;
      if (seen.has(key)) return;
      seen.add(key);
      depth.add(instanced ? new THREE.InstancedMesh(g, this.depth, 1) : new THREE.Mesh(g, this.depth));
    });
    const blur = new THREE.Group();
    blur.add(new THREE.Mesh(this.blurPlane.geometry, this.hBlur), new THREE.Mesh(this.blurPlane.geometry, this.vBlur));
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    const done = Promise.all([renderer.compileAsync(depth, this.cam, scene), renderer.compileAsync(blur, this.cam)]);
    renderer.setRenderTarget(prev);
    return done;
  }

  private blur(renderer: THREE.WebGLRenderer, amount: number) {
    this.blurPlane.visible = true;
    this.blurPlane.material = this.hBlur;
    this.hBlur.uniforms.tDiffuse.value = this.rt.texture;
    this.hBlur.uniforms.h.value = amount / 256;
    renderer.setRenderTarget(this.rtBlur);
    renderer.render(this.blurPlane, this.cam);
    this.blurPlane.material = this.vBlur;
    this.vBlur.uniforms.tDiffuse.value = this.rtBlur.texture;
    this.vBlur.uniforms.v.value = amount / 256;
    renderer.setRenderTarget(this.rt);
    renderer.render(this.blurPlane, this.cam);
    this.blurPlane.visible = false;
  }

  /** Render the depth of `casters` from below and blur it into the shadow texture. */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, hidden: THREE.Object3D[], blur = 2.8) {
    const bg = scene.background;
    const prevTarget = renderer.getRenderTarget();
    const prevAlpha = renderer.getClearAlpha();
    const prevAuto = renderer.shadowMap.autoUpdate;
    scene.background = null;
    const vis = hidden.map((o) => o.visible);
    hidden.forEach((o) => (o.visible = false));
    this.plane.visible = false;
    renderer.setClearAlpha(0);
    scene.overrideMaterial = this.depth;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, this.cam);
    scene.overrideMaterial = null;
    this.blur(renderer, blur);
    this.blur(renderer, blur * 0.4);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearAlpha(prevAlpha);
    renderer.shadowMap.autoUpdate = prevAuto;
    hidden.forEach((o, i) => (o.visible = vis[i]));
    this.plane.visible = true;
    scene.background = bg;
  }

  dispose() {
    this.rt.dispose();
    this.rtBlur.dispose();
    this.plane.geometry.dispose();
    this.plane.material.dispose();
    this.depth.dispose();
    this.hBlur.dispose();
    this.vBlur.dispose();
  }
}

export class StudioSet {
  readonly sweep: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly shadows: ContactShadows;
  readonly environment: THREE.Texture;

  constructor(
    readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    shadowResolution = 512,
  ) {
    this.shadows = new ContactShadows(10, 10, 2.6, shadowResolution);
    this.environment = studioEnvironment(renderer);
    scene.environment = this.environment;
    scene.environmentIntensity = 1;

    this.sweep = new THREE.Mesh(
      sweepGeometry(),
      new THREE.MeshStandardMaterial({ color: '#3b3b3b', roughness: 0.92, metalness: 0, envMapIntensity: 0.12, dithering: true }),
    );
    scene.add(this.sweep);

    this.shadows.group.position.y = 0.002;
    scene.add(this.shadows.group);

    // Key: a big soft spot — its falloff paints the sweep like a real softbox.
    const key = new THREE.SpotLight('#ffffff', 3.3, 0, 0.62, 1, 0);
    key.position.set(-4.5, 9.5, 7.5);
    key.target.position.set(0.4, 0.6, -1.2);
    const fill = new THREE.DirectionalLight('#ffffff', 0.55);
    fill.position.set(6, 2.5, 8);
    const rim = new THREE.DirectionalLight('#ffffff', 1.9);
    rim.position.set(4, 6, -8);
    const sky = new THREE.HemisphereLight('#ffffff', '#6b6b6b', 0.42);
    scene.add(key, key.target, fill, rim, sky);
  }

  setPaper(color: string | null) {
    this.sweep.visible = color !== null;
    if (color) this.sweep.material.color.set(color);
    // Shadows read darker on light paper; keep them soft on dark paper.
    this.shadows.opacity = color === null ? 0.7 : 0.85;
  }

  update(renderer: THREE.WebGLRenderer) {
    this.shadows.update(renderer, this.scene, [this.sweep]);
  }

  dispose() {
    this.sweep.geometry.dispose();
    this.sweep.material.dispose();
    this.shadows.dispose();
    this.environment.dispose();
  }
}
