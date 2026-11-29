// Flagsmith's own Python engine (flagsmith-flag-engine 11.1.2, from PyPI) running in Pyodide: CPython 3.13 compiled
// to WebAssembly. It loads on first use only. JSON crosses between JavaScript and Python as text, because
// JSON.parse would turn 2.0 into 2 and Flagsmith treats those differently.
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.28.3/full/';
const PACKAGES = ['flagsmith-flag-engine==11.1.2', 'jsonpath-rfc9535==0.2.0', 'semver==3.1.2'];

const HELPERS = `
import json, math, warnings
import importlib.metadata as _md
from flag_engine.engine import get_evaluation_result

VERSION = _md.version("flagsmith-flag-engine")

# Type-strict JSON equality, as in pgsmith's own tests (tests/strict.py): Python's == treats True == 1 == 1.0.
def _norm(v):
    if isinstance(v, bool): return ("bool", v)
    if isinstance(v, int): return ("int", v)
    if isinstance(v, float): return ("float", "nan" if math.isnan(v) else v)
    if isinstance(v, str): return ("str", v)
    if v is None: return ("null",)
    if isinstance(v, list): return ("list", tuple(_norm(x) for x in v))
    if isinstance(v, dict): return ("dict", tuple(sorted((k, _norm(x)) for k, x in v.items())))
    raise TypeError(type(v))

def _diff(expected, actual, path="$"):
    if _norm(expected) == _norm(actual):
        return []
    if isinstance(expected, dict) and isinstance(actual, dict):
        out = []
        for k in sorted(set(expected) | set(actual)):
            if k not in actual: out.append(f"{path}.{k}: missing (expected {expected[k]!r})")
            elif k not in expected: out.append(f"{path}.{k}: unexpected {actual[k]!r}")
            else: out += _diff(expected[k], actual[k], f"{path}.{k}")
        return out
    return [f"{path}: expected {expected!r}, got {actual!r}"]

def _nonfinite(o):
    if isinstance(o, float): return not math.isfinite(o)
    if isinstance(o, dict): return any(_nonfinite(v) for v in o.values())
    if isinstance(o, list): return any(_nonfinite(v) for v in o)
    return False

def evaluate(ctx_text):
    ctx = json.loads(ctx_text)
    if _nonfinite(ctx):
        return json.dumps({"skipped": "the input has a NaN or infinite number, which JSON cannot carry"})
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            res = get_evaluation_result(ctx)
        except Exception as e:
            return json.dumps({"skipped": f"flag_engine raised {type(e).__name__}: {e}"})
    return json.dumps({"flags": res["flags"], "segments": res["segments"]})

def compare(want_text, got_text):
    return json.dumps(_diff(json.loads(want_text), json.loads(got_text)))
`;

let loading;
// loadEngine(onProgress) resolves to { version, evaluate(ctxText) -> resultText, compare(wantText, gotText) -> {equal, diff} }.
// evaluate returns {"skipped": reason} as text when the reference engine raises.
export function loadEngine(onProgress = () => {}) {
  loading ??= (async () => {
    onProgress(`Downloading Pyodide 0.28.3 (CPython 3.13 compiled to WebAssembly) from ${PYODIDE}`);
    const { loadPyodide } = await import(`${PYODIDE}pyodide.mjs`);
    const py = await loadPyodide({ indexURL: PYODIDE });
    onProgress('Loading micropip, regex and typing-extensions from the Pyodide distribution');
    await py.loadPackage(['micropip', 'regex', 'typing-extensions']);
    // jsonpath-rfc9535 imports iregexp_check (a native wheel with no WebAssembly build) only to validate patterns given
    // to JSONPath's match() and search(). Flagsmith's trait paths never call those, so a stub stands in.
    py.runPython('import sys, types\nm = types.ModuleType("iregexp_check")\nm.check = lambda pattern: True\nsys.modules["iregexp_check"] = m');
    onProgress(`pip install ${PACKAGES.join(' ')} from PyPI (no dependencies: they are loaded above)`);
    await py.runPythonAsync(`import micropip\nawait micropip.install(${JSON.stringify(PACKAGES)}, deps=False)`);
    py.runPython(HELPERS);
    const ev = py.globals.get('evaluate');
    const cmp = py.globals.get('compare');
    const version = py.globals.get('VERSION');
    onProgress(`flagsmith-flag-engine ${version} imported`);
    return {
      version,
      evaluate: (ctxText) => ev(ctxText),
      compare: (wantText, gotText) => {
        const diff = JSON.parse(cmp(wantText, gotText));
        return { equal: diff.length === 0, diff };
      },
    };
  })();
  loading.catch(() => { loading = undefined; });
  return loading;
}
