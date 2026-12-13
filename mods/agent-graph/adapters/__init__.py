"""One module per harness, as mods/side/adapters: everything that knows it lives there, gathered in its HARNESS. A new
one is a module here and its row below, what marks its lines in transcripts.py KEYS, and its name in lib.js READ."""
from . import claude, codex, omp, pi

HARNESSES = {"claude": claude.HARNESS, "omp": omp.HARNESS, "pi": pi.HARNESS, "codex": codex.HARNESS}
