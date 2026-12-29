"""One module per harness, with each adapter gathered in its HARNESS. A new harness needs a module and its row below,
what marks its lines in transcripts.py KEYS, and its name in lib.js READ."""
from . import claude, codex, omp, pi

HARNESSES = {"claude": claude.HARNESS, "omp": omp.HARNESS, "pi": pi.HARNESS, "codex": codex.HARNESS}
