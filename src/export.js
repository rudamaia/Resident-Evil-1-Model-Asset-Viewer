"use strict";

// Export All is intentionally a separate classic script. The viewer's existing
// top-level bindings and decoders are shared with this script in the browser.
(function setupExportAll() {
  const button = document.querySelector("#exportAll");
  if (!button) return;

  const utf8 = new TextEncoder();
  const DEFAULT_CLIP_FPS = 30;
  let running = false;

  function syncButton() {
    button.disabled = running || !state.disc || state.busyDepth > 0;
  }

  new MutationObserver(syncButton).observe(busyOverlay, {
    attributes: true,
    attributeFilter: ["class"],
  });
  syncButton();

  button.addEventListener("click", async () => {
    if (running || !state.disc || state.busyDepth > 0) return;
    running = true;
    syncButton();
    const source = state.disc;
    const assets = state.assets.filter((asset) => asset.renderable || asset.image);
    const archive = new ZipArchive();
    const manifest = {
      format: "RE1 Model Viewer export v1",
      disc: source.file.name,
      generatedAt: new Date().toISOString(),
      animationFps: DEFAULT_CLIP_FPS,
      models: [],
      images: [],
      errors: [],
      unsupported: state.assets
        .filter((asset) => !asset.renderable && !asset.image)
        .map((asset) => ({ path: asset.path, extension: asset.ext })),
      notes: [
        "The model files are glTF 2.0 binary GLB files.",
        "EMD meshes use rigid one-joint-per-vertex skinning and Generic-style skeletal animation.",
        "Clip labels describe detected motion, not verified in-game actions.",
        "Root motion from PSX pose offsets is retained as metadata only; it is not applied as translation tracks.",
        "EMD geometry with no matching animated bone is preserved as static, auxiliary rigid joints and listed in staticUnmappedObjects.",
        "BSS frames are experimental decodes; unsupported frames are reported in errors.",
        "No original disc assets are stored or uploaded by this website.",
      ],
    };

    try {
      setBusy(true, "Exporting disc assets", "Preparing archive...", 0);
      for (let index = 0; index < assets.length; index++) {
        const asset = assets[index];
        setBusy(
          true,
          "Exporting disc assets",
          (index + 1) + "/" + assets.length + ": " + asset.path,
          (index + 0.2) / (assets.length + 1),
        );

        try {
          // Do not use readIsoFileCached: an entire disc's decoded bytes
          // should not be retained in the viewer's long-lived caches.
          const bytes = await readIsoFile(source.file, source.layout, asset);
          if (asset.renderable) {
            const model = parseModelBytes(bytes, asset.path);
            const glb = await createModelGlb(asset, model);
            const filename = exportedName(asset, "glb");
            archive.add(filename, glb);
            manifest.models.push({
              source: asset.path,
              file: filename,
              meshVertices: model.vertices.length / 3,
              rigged: !!model.emdSource,
              boneCount: model.emdSource?.skeleton?.positions.length || 0,
              // The original viewer keeps objects without a matching skeleton
              // entry static; those are exported using auxiliary rigid joints.
              staticUnmappedObjects: model.emdSource
                ? [...new Set(model.emdSource.rawObjects
                    .filter((part) => part.triangleCount > 0 &&
                      part.objectIndex >= model.emdSource.skeleton.relpos.length)
                    .map((part) => part.objectIndex))]
                : [],
              animationClips: (model.animations || []).map((clip, clipIndex) => ({
                index: clipIndex,
                frames: clip.frames.length,
                label: clip.motion?.label || "unclassified",
              })),
              fallbackTexture: !!model.texture?.fallback,
            });
          } else if (asset.ext === "tim") {
            const texture = parseTimTexture(bytes, 0);
            if (texture.fallback) throw new Error("Unsupported TIM pixel format");
            const filename = exportedName(asset, "png");
            archive.add(filename, await texturePngBytes(texture));
            manifest.images.push({
              source: asset.path,
              file: filename,
              width: texture.width,
              height: texture.height,
            });
          } else if (asset.ext === "bss") {
            const frames = decodeBssMdecFrames(bytes);
            if (!frames.length) throw new Error("No decodable STRv3/MDEC background frames");
            const prefix = exportedStem(asset, "backgrounds");
            for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
              const frame = frames[frameIndex];
              const filename =
                prefix + "/screen_" + String(frameIndex + 1).padStart(3, "0") + ".png";
              archive.add(filename, await texturePngBytes(frame));
              manifest.images.push({
                source: asset.path,
                file: filename,
                screen: frameIndex + 1,
                width: frame.width,
                height: frame.height,
              });
            }
          }
        } catch (error) {
          manifest.errors.push({
            source: asset.path,
            message: String(error?.message || error),
          });
          console.warn("Could not export " + asset.path, error);
        }

        // Allow progress to paint and free intermediate pixel buffers.
        if (index % 2 === 0) await new Promise(requestAnimationFrame);
      }

      archive.add("manifest.json", utf8.encode(JSON.stringify(manifest, null, 2) + "\n"));
      setBusy(true, "Exporting disc assets", "Finishing ZIP archive...", 0.99);
      const zip = archive.finish();
      const filename =
        "RE1-Export-" + safePart(source.file.name.replace(/\.bin$/i, "")) + ".zip";
      const url = URL.createObjectURL(zip);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      const summary = "Export prepared: " + manifest.models.length +
        " models, " + manifest.images.length + " images, " +
        manifest.errors.length + " errors. See manifest.json in " + filename + ".";
      console.info(summary);
      window.alert(summary);
    } catch (error) {
      console.error("Export All failed", error);
      window.alert("Export failed: " + String(error?.message || error));
    } finally {
      running = false;
      setBusy(false);
      syncButton();
    }
  });

  function safePart(value) {
    const sanitized = String(value).replace(/[^a-z0-9._-]/gi, "_");
    return sanitized === "." || sanitized === ".." || !sanitized ? "_" : sanitized;
  }

  function exportedStem(asset, category) {
    const parts = asset.path
      .replace(/\\/g, "/")
      .replace(/;[0-9]+$/i, "")
      .split("/")
      .filter(Boolean)
      .map(safePart);
    if (!parts.length) throw new Error("Asset has no filename");
    parts[parts.length - 1] = parts[parts.length - 1].replace(/\.[^.]+$/, "");
    return category + "/" + parts.join("/");
  }

  function exportedName(asset, ext) {
    const category = asset.kind === "character"
      ? "characters"
      : asset.kind === "model"
        ? "enemies"
        : asset.kind === "item"
          ? "items"
          : asset.kind === "background"
            ? "backgrounds"
            : "textures";
    return exportedStem(asset, category) + "." + ext;
  }

  async function texturePngBytes(texture) {
    if (!texture?.rgba || !texture.width || !texture.height) {
      throw new Error("Image has no decoded pixels");
    }
    const surface = document.createElement("canvas");
    surface.width = texture.width;
    surface.height = texture.height;
    const context = surface.getContext("2d");
    if (!context) throw new Error("2D canvas unavailable");
    const image = context.createImageData(texture.width, texture.height);
    image.data.set(texture.rgba);
    context.putImageData(image, 0, 0);
    const blob = await new Promise((resolve, reject) =>
      surface.toBlob(
        (result) => result ? resolve(result) : reject(new Error("PNG encoding failed")),
        "image/png",
      ),
    );
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function createModelGlb(asset, model) {
    if (!model.vertices?.length || !model.indices?.length) {
      throw new Error("Empty or unsupported geometry");
    }
    const writer = new GltfWriter();
    const gltf = writer.gltf;
    const pos = model.vertices;
    const positions = writer.accessor(pos, "VEC3", 34962, true);
    const texcoords = writer.accessor(model.texCoords, "VEC2", 34962);
    const indices = writer.accessor(model.indices, "SCALAR", 34963);

    const attributes = { POSITION: positions, TEXCOORD_0: texcoords };
    const modelNode = { name: safePart(asset.path), mesh: 0 };
    gltf.nodes = [{ name: "ModelRoot", children: [1] }, modelNode];
    gltf.scenes = [{ nodes: [0] }];
    gltf.scene = 0;
    gltf.meshes = [{
      name: safePart(asset.path),
      primitives: [{ attributes, indices, material: 0, mode: 4 }],
    }];

    const textureBytes = await texturePngBytes(model.texture || createFallbackTexture());
    const imageView = writer.view(textureBytes);
    gltf.images = [{ bufferView: imageView, mimeType: "image/png" }];
    gltf.samplers = [{
      magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071,
    }];
    gltf.textures = [{ sampler: 0, source: 0 }];
    gltf.materials = [{
      name: "PSX Texture",
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        metallicFactor: 0,
        roughnessFactor: 1,
      },
      alphaMode: "MASK",
      alphaCutoff: 0.5,
      doubleSided: true,
      extensions: { KHR_materials_unlit: {} },
    }];
    gltf.extensionsUsed = ["KHR_materials_unlit"];
    gltf.extras = {
      source: asset.path,
      viewer: "RE1 PS1 Model Viewer",
      coordinateSystem: "Right-handed, converted from PSX",
    };

    if (model.emdSource) {
      appendEmdSkinAndClips(writer, model, modelNode, attributes);
    }

    return writer.finish();
  }

  function appendEmdSkinAndClips(writer, model, modelNode, attributes) {
    const gltf = writer.gltf;
    const source = model.emdSource;
    const skeleton = source.skeleton;
    const boneCount = skeleton.relpos.length;
    if (!boneCount || boneCount > 65535) {
      throw new Error("Invalid EMD bone count");
    }

    // The displayed triangles retain raw-object order, so we can restore
    // the joint assignment discarded by buildEmdGeometry().
    const assignment = [];
    for (const part of source.rawObjects) {
      for (let triangle = 0; triangle < part.triangleCount; triangle++) {
        const offset = part.triangleOffset + triangle * 28;
        const a = readUint16LE(source.bytes, offset + 18);
        const b = readUint16LE(source.bytes, offset + 22);
        const c = readUint16LE(source.bytes, offset + 26);
        if (a < part.objectVertices.length &&
            b < part.objectVertices.length &&
            c < part.objectVertices.length) {
          assignment.push(part.objectIndex, part.objectIndex, part.objectIndex);
        }
      }
    }
    if (assignment.length !== model.vertices.length / 3) {
      throw new Error("Bone-to-triangle mapping does not match mesh geometry");
    }
    // EMD meshes sometimes contain more geometric parts than animated bones.
    // The viewer draws these parts without applying a bone transform.
    // Preserve that behavior with one stationary auxiliary joint per such
    // part rather than rejecting the entire character or enemy.
    const unmappedObjects = [...new Set(
      assignment.filter((objectIndex) => objectIndex >= boneCount),
    )].sort((a, b) => a - b);
    const jointCount = boneCount + unmappedObjects.length;
    if (jointCount > 65535) {
      throw new Error("EMD requires too many rigid joints");
    }
    const auxiliaryJoints = new Map(
      unmappedObjects.map((objectIndex, index) => [objectIndex, boneCount + index]),
    );
    const joints = jointCount <= 256
      ? new Uint8Array(assignment.length * 4)
      : new Uint16Array(assignment.length * 4);
    const weights = new Float32Array(assignment.length * 4);
    for (let i = 0; i < assignment.length; i++) {
      const objectIndex = assignment[i];
      const joint = objectIndex < boneCount
        ? objectIndex
        : auxiliaryJoints.get(objectIndex);
      if (!Number.isInteger(joint) || joint >= jointCount) {
        throw new Error("Unable to assign EMD geometry to a rigid joint");
      }
      joints[i * 4] = joint;
      weights[i * 4] = 1;
    }
    attributes.JOINTS_0 = writer.accessor(joints, "VEC4", 34962);
    attributes.WEIGHTS_0 = writer.accessor(weights, "VEC4", 34962);

    // Match buildEmdGeometry's bind-pose normalization exactly. Unlike
    // the viewer's per-frame re-normalization, this remains fixed per clip.
    const rawBounds = [];
    for (const part of source.rawObjects) {
      const jointPosition = skeleton.positions[part.objectIndex] || [0, 0, 0];
      for (const vertex of part.objectVertices) {
        rawBounds.push(
          (jointPosition[0] + vertex[0]) / 180,
          -(jointPosition[1] + vertex[1]) / 180,
          (jointPosition[2] + vertex[2]) / 180,
        );
      }
    }
    if (!rawBounds.length) throw new Error("Missing EMD bind positions");
    const bounds = measureBounds(rawBounds);
    const largest = Math.max(...bounds.size) || 1;
    const scale = 2.8 / largest;
    const shift = [
      bounds.center[0] * scale,
      -bounds.center[1] * scale,
      -bounds.center[2] * scale,
    ];
    const convertedPosition = (pos) => [
      (-pos[0] / 180) * scale,
      (-pos[1] / 180) * scale,
      (pos[2] / 180) * scale,
    ];

    const jointNodeIndices = skeleton.relpos.map((relpos, i) => {
      const index = gltf.nodes.length;
      const translation = convertedPosition(relpos);
      if (skeleton.parents[i] < 0) {
        for (let axis = 0; axis < 3; axis++) translation[axis] += shift[axis];
      }
      gltf.nodes.push({
        name: "Bone_" + String(i).padStart(2, "0"),
        translation,
      });
      return index;
    });
    // Extra geometry is not driven by the PSX pose table. Keep it fixed in
    // model space with identity bind transforms, but expose each part as its
    // own joint so it can be inspected or attached properly in Unity later.
    for (const objectIndex of unmappedObjects) {
      const nodeIndex = gltf.nodes.length;
      gltf.nodes.push({
        name: "UnmappedPart_" + String(objectIndex).padStart(2, "0"),
        extras: { sourceObjectIndex: objectIndex, animated: false },
      });
      gltf.nodes[0].children.push(nodeIndex);
      jointNodeIndices.push(nodeIndex);
    }
    gltf.extras.staticUnmappedObjects = unmappedObjects;
    const bindInverse = new Float32Array(jointCount * 16);
    for (let bone = 0; bone < boneCount; bone++) {
      const parent = skeleton.parents[bone];
      const nodeIndex = jointNodeIndices[bone];
      if (parent >= 0 && parent < boneCount && parent !== bone) {
        const parentNode = gltf.nodes[jointNodeIndices[parent]];
        if (!parentNode.children) parentNode.children = [];
        parentNode.children.push(nodeIndex);
      } else {
        gltf.nodes[0].children.push(nodeIndex);
      }

      const position = convertedPosition(skeleton.positions[bone]);
      for (let axis = 0; axis < 3; axis++) position[axis] += shift[axis];
      const start = bone * 16;
      bindInverse.set([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        -position[0], -position[1], -position[2], 1,
      ], start);
    }

    for (let bone = boneCount; bone < jointCount; bone++) {
      bindInverse.set([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ], bone * 16);
    }

    gltf.skins = [{
      name: "PSX Rigid Skeleton",
      joints: jointNodeIndices,
      // ModelRoot is the common ancestor when auxiliary static joints exist.
      skeleton: unmappedObjects.length
        ? 0
        : jointNodeIndices[Math.max(0, skeleton.parents.findIndex((parent) => parent < 0))],
      inverseBindMatrices: writer.accessor(bindInverse, "MAT4"),
    }];
    modelNode.skin = 0;

    const clips = model.animations || [];
    gltf.animations = [];
    for (let clipIndex = 0; clipIndex < clips.length; clipIndex++) {
      const clip = clips[clipIndex];
      const poses = clip.frames
        .map((index) => skeleton.poses[index])
        .filter(Boolean);
      if (!poses.length) continue;
      // A single-pose animation needs a nonzero duration for some importers.
      if (poses.length === 1) poses.push(poses[0]);
      const times = new Float32Array(poses.length);
      for (let frame = 0; frame < poses.length; frame++) {
        times[frame] = frame / DEFAULT_CLIP_FPS;
      }
      const input = writer.accessor(times, "SCALAR", undefined, true);
      const animation = {
        name: "Clip_" + String(clipIndex).padStart(3, "0") +
          "_" + (clip.motion?.type || "unknown"),
        samplers: [],
        channels: [],
        extras: {
          sourceFrameIndices: clip.frames,
          psxRootOffsets: poses.map((pose) => pose.offset),
          rootMotionApplied: false,
        },
      };
      for (let bone = 0; bone < boneCount; bone++) {
        const rotations = new Float32Array(poses.length * 4);
        let previous = null;
        for (let frame = 0; frame < poses.length; frame++) {
          const quat = psxQuaternion(poses[frame].angles[bone] || [0, 0, 0]);
          // Quaternion antipodes represent the same orientation. Maintain
          // continuity to prevent unintended long spins during interpolation.
          if (previous && dot4(previous, quat) < 0) {
            for (let axis = 0; axis < 4; axis++) quat[axis] = -quat[axis];
          }
          rotations.set(quat, frame * 4);
          previous = quat;
        }
        const output = writer.accessor(rotations, "VEC4");
        const sampler = animation.samplers.length;
        animation.samplers.push({ input, output, interpolation: "LINEAR" });
        animation.channels.push({
          sampler,
          target: { node: jointNodeIndices[bone], path: "rotation" },
        });
      }
      gltf.animations.push(animation);
    }
  }

  function dot4(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  }

  function psxQuaternion(angles) {
    // The viewer uses Rz * Ry * Rx in original PSX coordinates, then
    // mirrors X and flips Y. Conjugating by diag(-1,-1,+1) negates X/Y.
    const x = -angles[0] * Math.PI / 4096;
    const y = -angles[1] * Math.PI / 4096;
    const z = angles[2] * Math.PI / 4096;
    const sx = Math.sin(x), cx = Math.cos(x);
    const sy = Math.sin(y), cy = Math.cos(y);
    const sz = Math.sin(z), cz = Math.cos(z);
    return [
      sx * cy * cz - cx * sy * sz,
      cx * sy * cz + sx * cy * sz,
      cx * cy * sz - sx * sy * cz,
      cx * cy * cz + sx * sy * sz,
    ];
  }

  class GltfWriter {
    constructor() {
      this.gltf = {
        asset: { version: "2.0", generator: "RE1 Model Asset Viewer Export All" },
        buffers: [],
        bufferViews: [],
        accessors: [],
      };
      this.chunks = [];
      this.length = 0;
    }

    view(data, target) {
      const bytes = new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
      while (this.length % 4) {
        this.chunks.push(new Uint8Array(1));
        this.length++;
      }
      const view = {
        buffer: 0,
        byteOffset: this.length,
        byteLength: bytes.length,
      };
      if (target) view.target = target;
      const index = this.gltf.bufferViews.push(view) - 1;
      this.chunks.push(bytes);
      this.length += bytes.length;
      return index;
    }

    accessor(data, type, target, bounds = false) {
      const componentType = data instanceof Float32Array ? 5126
        : data instanceof Uint8Array ? 5121
          : data instanceof Uint16Array ? 5123 : null;
      if (!componentType) throw new Error("Unsupported glTF accessor type");
      const components = {
        SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16,
      }[type];
      if (!components || data.length % components) {
        throw new Error("Invalid glTF accessor dimensions");
      }
      const view = this.view(data, target);
      const result = {
        bufferView: view,
        componentType,
        count: data.length / components,
        type,
      };
      if (bounds) {
        const min = Array(components).fill(Infinity);
        const max = Array(components).fill(-Infinity);
        for (let i = 0; i < data.length; i += components) {
          for (let component = 0; component < components; component++) {
            const value = data[i + component];
            if (!Number.isFinite(value)) {
              throw new Error("Non-finite geometry or animation component");
            }
            min[component] = Math.min(min[component], value);
            max[component] = Math.max(max[component], value);
          }
        }
        result.min = min;
        result.max = max;
      }
      return this.gltf.accessors.push(result) - 1;
    }

    finish() {
      while (this.length % 4) {
        this.chunks.push(new Uint8Array(1));
        this.length++;
      }
      this.gltf.buffers = [{ byteLength: this.length }];
      const json = utf8.encode(JSON.stringify(this.gltf));
      const jsonLength = (json.length + 3) & ~3;
      const total = 12 + 8 + jsonLength + 8 + this.length;
      if (total > 0xffffffff) throw new Error("GLB exceeds 4 GB");
      const result = new Uint8Array(total);
      const header = new DataView(result.buffer);
      header.setUint32(0, 0x46546c67, true);
      header.setUint32(4, 2, true);
      header.setUint32(8, total, true);
      header.setUint32(12, jsonLength, true);
      header.setUint32(16, 0x4e4f534a, true);
      result.fill(0x20, 20, 20 + jsonLength);
      result.set(json, 20);
      const binHeader = 20 + jsonLength;
      header.setUint32(binHeader, this.length, true);
      header.setUint32(binHeader + 4, 0x004e4942, true);
      let cursor = binHeader + 8;
      for (const chunk of this.chunks) {
        result.set(chunk, cursor);
        cursor += chunk.byteLength;
      }
      return result;
    }
  }

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[i] = value >>> 0;
  }

  function crc32(bytes) {
    let value = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      value = crcTable[(value ^ bytes[i]) & 0xff] ^ (value >>> 8);
    }
    return (value ^ 0xffffffff) >>> 0;
  }

  class ZipArchive {
    constructor() {
      this.parts = [];
      this.records = [];
      this.length = 0;
      this.paths = new Set();
    }

    add(path, data) {
      if (this.paths.has(path)) throw new Error("Duplicate ZIP path: " + path);
      if (this.records.length >= 65535) throw new Error("ZIP file count limit reached");
      const name = utf8.encode(path);
      const bytes = typeof data === "string" ? utf8.encode(data) : data;
      if (!(bytes instanceof Uint8Array)) throw new Error("ZIP entry must be bytes");
      if (bytes.length > 0xffffffff || this.length + 30 + name.length + bytes.length > 0xffffffff) {
        throw new Error("ZIP32 size limit reached");
      }
      if (name.length > 65535) throw new Error("ZIP filename too long");
      const sum = crc32(bytes);
      const local = new Uint8Array(30 + name.length);
      const dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true); // UTF-8 filenames.
      dv.setUint16(8, 0, true); // Stored (uncompressed).
      dv.setUint32(14, sum, true);
      dv.setUint32(18, bytes.length, true);
      dv.setUint32(22, bytes.length, true);
      dv.setUint16(26, name.length, true);
      local.set(name, 30);
      this.records.push({
        name, length: bytes.length, crc: sum, offset: this.length,
      });
      this.paths.add(path);
      this.parts.push(local, bytes);
      this.length += local.length + bytes.length;
    }

    finish() {
      const directory = [];
      let directorySize = 0;
      for (const record of this.records) {
        const central = new Uint8Array(46 + record.name.length);
        const dv = new DataView(central.buffer);
        dv.setUint32(0, 0x02014b50, true);
        dv.setUint16(4, 20, true);
        dv.setUint16(6, 20, true);
        dv.setUint16(8, 0x0800, true);
        dv.setUint32(16, record.crc, true);
        dv.setUint32(20, record.length, true);
        dv.setUint32(24, record.length, true);
        dv.setUint16(28, record.name.length, true);
        dv.setUint32(42, record.offset, true);
        central.set(record.name, 46);
        directory.push(central);
        directorySize += central.length;
      }
      if (this.length + directorySize + 22 > 0xffffffff) {
        throw new Error("ZIP32 archive exceeds 4 GB");
      }
      const end = new Uint8Array(22);
      const dv = new DataView(end.buffer);
      dv.setUint32(0, 0x06054b50, true);
      dv.setUint16(8, this.records.length, true);
      dv.setUint16(10, this.records.length, true);
      dv.setUint32(12, directorySize, true);
      dv.setUint32(16, this.length, true);
      return new Blob([...this.parts, ...directory, end], {
        type: "application/zip",
      });
    }
  }

  // Pure helpers exposed for synthetic tests (never reads the user's disc).
  window.RE1ExportTest = {
    GltfWriter, ZipArchive, psxQuaternion, createModelGlb, crc32,
  };
})();