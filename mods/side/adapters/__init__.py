"""One module per harness. Each exposes locate(req, env) -> dict and copy(req, env) -> dict;
answers report failures as {"error": {code, message}}. chat.py and
pi_format.py are shared by adapters, not harnesses."""
from . import antigravity, claude, codex, omp, opencode, pi

ADAPTERS = {"claude": claude, "codex": codex, "opencode": opencode, "pi": pi, "omp": omp, "antigravity": antigravity}
