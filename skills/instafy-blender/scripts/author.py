"""Run a new modeling script with the invoking agent's authority, never on import."""
import json
from pathlib import Path
import runpy
import traceback

import bpy

work = Path.cwd()
source = work / "source.blend"
script = work / "model.py"
try:
    if source.exists():
        if "FINISHED" not in bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False, use_scripts=False):
            raise ValueError("Could not open the saved scene.")
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.context.scene.unit_settings.system = "METRIC"
    runpy.run_path(str(script), run_name="__main__")
    bpy.context.view_layer.update()
    bpy.context.preferences.filepaths.save_version = 0
    if "FINISHED" not in bpy.ops.wm.save_as_mainfile(filepath=str(work / "draft.blend"), compress=True):
        raise ValueError("Could not save the Blender draft.")
except Exception as exc:
    frames = traceback.extract_tb(exc.__traceback__)
    line = getattr(exc, "lineno", None) or next(
        (f.lineno for f in reversed(frames) if f.filename == str(script)), None)
    where = f"line {line}" if line else "draft"
    message = f"Blender Python {where}: {type(exc).__name__}: {str(exc)[:240]}"
    (work / "failure.json").write_text(json.dumps({"error": message}))
    raise
