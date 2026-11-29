"""Woche-1-Test: Text → Bild → 3D über fal.ai. Misst Latenz je Stufe und speichert Bild + GLB in out/3d/.

Braucht einen fal.ai-Schlüssel in der Umgebung:
  export FAL_KEY=...
  uv run python tests/test_3d.py                 # alle Prompts, alle 3D-Modelle
  uv run python tests/test_3d.py trellis2 2      # nur ein Modell, nur die ersten 2 Prompts

Die Endpunkt-Namen und Parameter stammen von den fal.ai-Modellseiten (Stand 11/2026)
und sind noch nicht gegen die laufende API geprüft – beim ersten Lauf Fehlermeldungen beachten.
"""
from dotenv import load_dotenv

load_dotenv(__import__("pathlib").Path(__file__).parent.parent / ".env")
import json
import sys
import time
from pathlib import Path

import fal_client
import httpx

OUT = Path(__file__).parent.parent / "out" / "3d"

IMAGE_MODEL = "fal-ai/flux/schnell"
MODELS_3D = {
    "trellis2": ("fal-ai/trellis-2", lambda url: {"image_url": url, "resolution": 1024}),
    "trellis2-leicht": ("fal-ai/trellis-2", lambda url: {"image_url": url, "resolution": 512, "decimation_target": 40000, "texture_size": 1024}),
    "hunyuan-v2-turbo": ("fal-ai/hunyuan3d/v2/turbo", lambda url: {"input_image_url": url, "textured_mesh": True}),
    "hunyuan-v31-rapid": ("fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d", lambda url: {"input_image_url": url}),
}

PROMPTS = {
    "hirsch": "a giant white stag with large antlers",
    "wal": "a blue whale",
    "mantel": "a red wool coat",
    "glastreppe": "a spiral staircase made of glass",
    "klavier": "an old grand piano",
    "qualle": "a glowing translucent jellyfish with long tentacles",
    "buch": "an open antique book",
    "oma": "an elderly woman in a cardigan, full body",
    "haus": "a small wooden house with a red roof",
    "eule": "a golden owl statue",
}
IMAGE_SUFFIX = ", single object, centered, full view, plain white background, studio lighting, photorealistic"


def find_glb(result) -> str | None:
    """Sucht in der Antwort die erste URL, die auf ein GLB zeigt (Feldnamen unterscheiden sich je Modell)."""
    if isinstance(result, dict):
        url = result.get("url")
        if isinstance(url, str) and ".glb" in url:
            return url
        for v in result.values():
            if found := find_glb(v):
                return found
    elif isinstance(result, list):
        for v in result:
            if found := find_glb(v):
                return found
    return None


def main():
    only_model = sys.argv[1] if len(sys.argv) > 1 else None
    limit = int(sys.argv[2]) if len(sys.argv) > 2 else len(PROMPTS)
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []

    for name, prompt in list(PROMPTS.items())[:limit]:
        t = time.time()
        img = fal_client.subscribe(IMAGE_MODEL, arguments={"prompt": prompt + IMAGE_SUFFIX, "image_size": "square_hd"})
        img_url = img["images"][0]["url"]
        t_img = time.time() - t
        (OUT / f"{name}.jpg").write_bytes(httpx.get(img_url).content)
        print(f"{name}: Bild {t_img:.1f}s")

        for key, (endpoint, make_args) in MODELS_3D.items():
            if only_model and key != only_model:
                continue
            t = time.time()
            try:
                res = fal_client.subscribe(endpoint, arguments=make_args(img_url))
                dt = time.time() - t
                glb = find_glb(res)
                if not glb:
                    raise RuntimeError(f"kein GLB in Antwort: {json.dumps(res)[:300]}")
                data = httpx.get(glb, timeout=120).content
                (OUT / f"{name}_{key}.glb").write_bytes(data)
                rows.append({"object": name, "model": key, "image_s": round(t_img, 1), "mesh_s": round(dt, 1), "mb": round(len(data) / 1e6, 1)})
                print(f"  {key}: {dt:.1f}s, {len(data) / 1e6:.1f} MB")
            except Exception as e:  # ein Modell darf scheitern, der Vergleich läuft weiter
                rows.append({"object": name, "model": key, "error": str(e)[:300]})
                print(f"  {key}: FEHLER {e}")

    (OUT / "results.json").write_text(json.dumps(rows, indent=2))
    print("\nMittelwerte:")
    for key in MODELS_3D:
        ok = [r for r in rows if r["model"] == key and "mesh_s" in r]
        if ok:
            print(f"  {key}: {sum(r['mesh_s'] for r in ok) / len(ok):.1f}s, {len(ok)} von {sum(r['model'] == key for r in rows)} ok")


if __name__ == "__main__":
    main()
