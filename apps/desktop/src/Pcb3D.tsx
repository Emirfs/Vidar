/**
 * The board in 3D (ADR 0027): the service turns the revision into binary glTF (tscircuit's board, copper,
 * silkscreen and part bodies) and three.js shows it here; drag to turn it, the wheel to zoom. Loaded only
 * when the 3D tab opens, so the rest of the app never carries three.js.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n.tsx";
import { useStore } from "./store.tsx";

export default function Board3D({ designId, revision }: { designId: string; revision: number }) {
  const { request } = useStore();
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    let cleanup = () => {};
    setState("loading");
    void (async () => {
      const [THREE, { GLTFLoader }, { OrbitControls }, ack] = await Promise.all([
        import("three"),
        import("three/examples/jsm/loaders/GLTFLoader.js"),
        import("three/examples/jsm/controls/OrbitControls.js"),
        request({ type: "board_model", designId, ...(revision > 0 ? { revision } : {}) }),
      ]);
      if (disposed) return;
      if (!ack.ok || !ack.boardModel) {
        setError(ack.error ?? t("The 3D view could not be made."));
        setState("failed");
        return;
      }
      const bytes = Uint8Array.from(atob(ack.boardModel), (c) => c.charCodeAt(0));
      const gltf = await new GLTFLoader().parseAsync(bytes.buffer, "");
      if (disposed) return;

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(window.devicePixelRatio);
      element.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.2));
      const sun = new THREE.DirectionalLight(0xffffff, 1.6);
      sun.position.set(30, 60, 40);
      scene.add(sun);
      scene.add(gltf.scene);

      const bounds = new THREE.Box3().setFromObject(gltf.scene);
      const center = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3()).length() || 50;
      const camera = new THREE.PerspectiveCamera(35, 1, size / 100, size * 20);
      camera.position.copy(center).add(new THREE.Vector3(size * 0.55, size * 0.75, size * 0.85));
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(center);
      controls.enableDamping = true;

      const fit = () => {
        const { clientWidth: w, clientHeight: h } = element;
        if (w === 0 || h === 0) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      fit();
      const observer = new ResizeObserver(fit);
      observer.observe(element);
      let frame = 0;
      const loop = () => {
        controls.update();
        renderer.render(scene, camera);
        frame = requestAnimationFrame(loop);
      };
      loop();
      setState("ready");
      cleanup = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        controls.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
    })().catch((failure: unknown) => {
      if (disposed) return;
      setError(failure instanceof Error ? failure.message : String(failure));
      setState("failed");
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, [designId, revision, request]);

  return (
    <div className="pcb-3d" ref={host}>
      {state === "loading" && <p className="muted pcb-empty">{t("Building the 3D view…")}</p>}
      {state === "failed" && <p className="inline-error pcb-empty">{error}</p>}
    </div>
  );
}
