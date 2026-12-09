# RE1 PS1 Model Viewer Prototype

Access on GitHub Pages here - https://zakhooper93.github.io/Resident-Evil-1-Model-Asset-Viewer/

This is the first working slice of a browser-based Resident Evil 1 PS1 model viewer.

YOU MUST PROVIDE YOUR OWN BIN FILES. I am not getting sued by Capcom, thanks!

Upon loading an RE1, you will have an option to preload all of the data. This is recommended.

Currently, the viewer allows you to view all character, enemy (with animations) and item models with textures and wireframe options.
It also allowed you to view all image files, included static UI elements and all prerendered background images, with zoom and pan functionality.



There is a patreon button if you wanted to buy me a drink. Ironically, I don't drink coffee anymore! ☕

Run it from a local server:

```powershell
cd re1-model-viewer-prototype
node server.js
```
<img width="1902" height="924" alt="image" src="https://github.com/user-attachments/assets/4f6ff54c-3230-44e9-80fb-4b1845636937" />
<img width="1903" height="924" alt="image" src="https://github.com/user-attachments/assets/90e1aad6-f123-4d33-aeec-572543afd780" />
<img width="1905" height="926" alt="image" src="https://github.com/user-attachments/assets/eabb69e7-7f34-4f66-9b9d-5a5ec3953f14" />
<img width="1908" height="923" alt="image" src="https://github.com/user-attachments/assets/9b275f82-b8f7-466a-baeb-1476eefa1495" />
<img width="1905" height="915" alt="image" src="https://github.com/user-attachments/assets/1730aedf-8bf0-4271-8b8a-c0a5fff39aca" />

## Export All ZIP (fork feature)

Load your own RE1 PSX `.bin` disc image, then click **Export All ZIP** next to the Prev/Next controls. The browser processes supported assets locally and downloads one archive containing:

- `characters/*.glb`, `enemies/*.glb`: textured rigid-skinned meshes with the parsed PSX bone hierarchy and animation clips.
- `items/*.glb`: static textured meshes.
- `textures/*.png`: decoded TIM textures.
- `backgrounds/*/screen_###.png`: decoded BSS background frames when supported by the experimental decoder.
- `manifest.json`: asset paths, clip indices, detected motion labels, conversion errors, and unsupported disc entries.

**Important limitations:** The EMD rig uses rigid one-bone-per-vertex skinning suitable for a generic skeleton, not a retargetable Humanoid rig. Animation timestamps assume 30 FPS; movement labels are heuristic. Original PSX root offsets are preserved as metadata but are not applied as root-motion animation. The viewer itself dynamically recenters animated geometry each frame, whereas the GLB uses a stable bind space; compare results in Unity and adjust if necessary. This exporter has not been validated against a real game disc or a Unity importer yet. `.glb` is a glTF 2.0 file; importing it into Unity may require a glTF importer such as UnityGLTF. All bytes stay in your browser until the download; no disc data is uploaded. The ZIP uses the uncompressed ZIP32 format and may consume substantial browser memory. For large images, failures are recorded in `manifest.json` instead of stopping the rest of the export.

Only decoded formats currently recognized by the viewer are exported. This does not export every proprietary resource stored on the disc.

## Native weapon animations and held weapons

The browser ZIP does not include the separate EMW weapon banks. Use the new [headless native EMW exporter](tools/native-emw/README.md) with the original disc and the character GLBs from the browser export to recover weapon-specific walk, run, aiming, firing and reload clips plus native joint14 weapon geometry. It preserves original clip indices and timing metadata, writes new GLBs and an evidence manifest, and requires no browser or Unity process. Candidate action labels and preview timing still require visual/native validation before gameplay use.
